import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import {
  buildSessionProjection, createEditToolDefinition, createWriteToolDefinition, estimateTokens, getLatestCompactionEntry, parseSkillBlock,
  type AgentSession, type AgentSessionEvent, type SessionEntry, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TurnCapture, TurnChangeStore, TurnSummary } from "@omnibuddy/turn-changes";
import type { AssistantMessage, ImageContent, StopReason, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentAttachment, PreparedAttachments, AgentRunTerminalStatus, ContextUsageInfo, ConversationForkPoint, ConversationHistoryItem, ConversationInput, ConversationPart, ConversationRun, ConversationStep, ConversationTool, ManualCompactionResult, QueuedPrompt, TurnPrompt } from "@omnibuddy/contracts";
import { createPiPromptQueue, type PrepareQueuedFiles } from "./prompt-queue.ts";

// Also shipped to the standalone worker. Keep this module compatible with Node's type stripping.
export const RUN_START = "omnibuddy.run-start";
const RUN_INPUT = "omnibuddy.run-input";
const RUN_END = "omnibuddy.run-end";
type RunEnd = { runId: string; status: AgentRunTerminalStatus; hasChanges?: boolean; changeWarning?: string };
type PiTurn = TurnPrompt & { requestId?: string };
const secretKey = /password|passwd|secret|token|api[-_]?key|authorization|cookie|private[-_]?key/i;

function preview(value: string, limit = 8192): string {
  const safe = value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[已隐藏]")
    .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, "$1 [已隐藏]")
    .replace(/((?:password|passwd|secret|token|api[-_]?key|authorization|cookie)[\w-]*["']?\s*(?:[:=]|\s)\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi, "$1[已隐藏]")
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]{12,}/g, "[已隐藏]");
  return safe.length > limit ? `${safe.slice(0, limit)}…` : safe;
}

function visibleText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("");
}

export function escapeAttribute(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// Keep /skill at the beginning. Pi can then expand it and preserve the references in userMessage.
function toPiPrompt(prompt: string, files?: PreparedAttachments["files"]) {
  if (!files?.length) return { text: prompt };
  const images: ImageContent[] = [];
  const blocks = files.map(({ id, name, path, size, image }) => {
    if (image) images.push({ type: "image", ...image });
    return '<file name="' + escapeAttribute(name) + '" path="' + escapeAttribute(path) + '" id="' + id + '" size="' + size + '" />';
  });
  const separator = !prompt ? "" : /^\/skill:\S+$/.test(prompt) ? " " : "\n\n";
  return { text: prompt + separator + "<attachments>\n" + blocks.join("\n") + "\n</attachments>", images };
}

/** Recover only the final, structured attachment block, never a user-supplied path. */
function displayPrompt(text: string) {
  const skill = parseSkillBlock(text);
  let prompt = skill ? skill.userMessage ?? "" : text;
  let attachments: AgentAttachment[] | undefined;
  const start = prompt.lastIndexOf("<attachments>\n");
  const end = prompt.lastIndexOf("\n</attachments>");
  if (start >= 0 && end > start && (!start || prompt.slice(0, start).endsWith("\n\n") || /^\/skill:\S+ $/.test(prompt.slice(0, start)))) {
    const tail = prompt.slice(end + "\n</attachments>".length);
    const lines = prompt.slice(start + "<attachments>\n".length, end).split("\n");
    const files: AgentAttachment[] = [];
    for (const line of lines) {
      const match = /^<file name="([^"]+)" path="[^"]+" id="([0-9a-f-]{36})" size="(\d+)" \/>$/.exec(line);
      if (!match) break;
      const name = match[1].replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
      files.push({ name, id: match[2], size: Number(match[3]) });
    }
    if (files.length === lines.length && (!tail || tail.startsWith("\n\n[Image"))) {
      attachments = files;
      prompt = prompt.slice(0, start).trimEnd();
    }
  }
  if (skill) prompt = `/skill:${skill.name}${prompt ? " " + prompt : ""}`;
  return { prompt, attachments, skill: skill?.name };
}

export function piPromptTitle(text: string) {
  const { prompt, attachments } = displayPrompt(text);
  return prompt || attachments?.[0]?.name || "";
}

export function piBranchAttachments(entries: SessionEntry[]) {
  const files = new Map<string, AgentAttachment>();
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    for (const file of displayPrompt(visibleText(entry.message.content)).attachments ?? []) files.set(file.id, file);
  }
  return [...files.values()];
}

/** Keep whole Pi exchanges, including tool results. A queued input starts the next visible turn. */
export function piForkEntries(entries: SessionEntry[], point: ConversationForkPoint): SessionEntry[] {
  const invalid = () => new Error("未找到这条已完成的回复，请刷新对话后重试。");
  if (!point || typeof point.runId !== "string" || !point.runId || !Number.isSafeInteger(point.turnIndex) || point.turnIndex < 0) {
    throw invalid();
  }
  let turn = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== "custom" || (entry.customType !== RUN_INPUT && entry.customType !== RUN_END)) continue;
    const data = entry.data as { runId?: string; status?: string } | undefined;
    if (data?.runId !== point.runId) continue;
    if (entry.customType === RUN_INPUT) {
      if (turn++ !== point.turnIndex) continue;
      // Close the copied run at the next input's timestamp without copying that input.
      return [...entries.slice(0, index), { ...entry, customType: RUN_END, data: { runId: point.runId, status: "completed" } }];
    }
    if (turn !== point.turnIndex || data.status !== "completed") throw invalid();
    // At the latest reply, include subsequent model settings and manual compactions too.
    const later = entries.slice(index + 1).some((item) => item.type === "message" || (item.type === "custom" && item.customType === RUN_START));
    return later ? entries.slice(0, index + 1) : entries;
  }
  // Plain Pi histories use the prompt entry ID for the run and have no OmniBuddy markers.
  const start = entries.findIndex((entry) => entry.id === point.runId && entry.type === "message" && entry.message.role === "user");
  if (start < 0 || point.turnIndex !== 0) throw invalid();
  const next = entries.findIndex((entry, index) => index > start && (
    (entry.type === "message" && entry.message.role === "user") || (entry.type === "custom" && entry.customType === RUN_START)
  ));
  const path = next < 0 ? entries : entries.slice(0, next);
  if (!path.slice(start).some((entry) => entry.type === "message" && entry.message.role === "assistant")) throw invalid();
  return path;
}

function textPhase(signature?: string) {
  if (!signature?.startsWith("{")) return;
  try {
    const { v, id, phase } = JSON.parse(signature);
    if (v === 1 && typeof id === "string" && (phase === "commentary" || phase === "final_answer")) return phase as "commentary" | "final_answer";
  } catch { /* Other providers can have opaque text signatures. */ }
}

function toolPart(id: string, name: string, args?: Record<string, unknown>): ConversationTool {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const resource = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].includes(name);
  const target = args?.path ?? args?.command ?? args?.pattern;
  const input = args && Object.keys(args).length ? JSON.stringify(args, (key, value) => {
    if (secretKey.test(key)) return "[已隐藏]";
    return typeof value === "string" ? preview(value) : value;
  }, 2) : undefined;
  const skill = name === "read" && typeof target === "string"
    ? /(?:^|[\\/])([^\\/]+)[\\/]SKILL\.md$/i.exec(target)?.[1] : undefined;
  return {
    type: "tool", id, name: mcp?.[2] ?? name, status: "queued", skill,
    server: mcp?.[1] ?? (resource ? String(args?.server ?? "") : undefined),
    target: typeof target === "string" ? preview(target, 160) : undefined,
    input: input ? preview(input) : undefined,
  };
}

function assistantParts(message: AssistantMessage): ConversationPart[] {
  const parts: ConversationPart[] = [];
  if (!Array.isArray(message.content)) {
    const text = visibleText(message.content);
    return text ? [{ type: "text", text }] : [];
  }
  for (const block of message.content) {
    if (block.type === "text" && block.text) {
      parts.push({ type: "text", text: block.text, phase: textPhase(block.textSignature) });
    } else if (block.type === "thinking" && !block.redacted && block.thinking) {
      parts.push({ type: "reasoning", text: block.thinking });
    } else if (block.type === "toolCall" && block.id && block.name) {
      parts.push(toolPart(block.id, block.name, block.arguments));
    }
  }
  return parts;
}

function stopStatus(reason?: StopReason): AgentRunTerminalStatus {
  if (reason === "aborted") return "cancelled";
  if (reason === "error") return "failed";
  if (reason === "length" || reason === "deferred" || reason === "pending") return "interrupted";
  return "completed";
}

// Metadata reads also open sessions. Only start extensions (including MCP) on first use.
const boundSessions = new WeakSet<AgentSession>();

async function bindSession(session: AgentSession) {
  if (boundSessions.has(session)) return;
  await session.bindExtensions({});
  boundSessions.add(session);
}

export function getPiContextUsage(session: AgentSession): ContextUsageInfo | null {
  const usage = session.getContextUsage();
  if (!usage) return null;
  const { tokens, contextWindow, percent } = usage;
  if (tokens != null) return { tokens, contextWindow, percent };

  // Until the next reply, use the same estimate as Pi's compaction result.
  const messages = session.sessionManager.buildSessionProjection().messages;
  const estimate = messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  return { tokens: estimate, contextWindow, percent: (estimate / contextWindow) * 100, estimated: true };
}

/** Scope overrides to one operation so a smaller window or a short history never lowers future budgets. */
function applyCompactionBudget(session: AgentSession) {
  const { model, settingsManager } = session;
  const usage = session.getContextUsage();
  if (!model || !usage) return;
  const original = settingsManager.getCompactionSettings(model);
  // Cap each budget at 20% of the active window, retaining Pi's smaller defaults or user settings.
  const limit = Math.floor(usage.contextWindow / 5);
  const reserveTokens = Math.min(original.reserveTokens, limit);
  let keepRecentTokens = Math.min(original.keepRecentTokens, limit);

  // Pi triggers on provider usage but cuts by character estimates. System prompts and
  // previous summaries can fill the window without adding any summarizable history.
  if (usage.tokens != null && usage.tokens > usage.contextWindow - reserveTokens) {
    const history = session.sessionManager.buildSessionProjection().messages
      .filter((message) => message.role !== "system" && message.role !== "compactionSummary");
    // Only shorten the retained tail when there is history beyond the first exchange.
    if (history.length > 2) {
      const size = history.reduce((sum, message) => sum + estimateTokens(message), 0);
      const tail = size - estimateTokens(history[0]) - estimateTokens(history[1]);
      keepRecentTokens = Math.min(keepRecentTokens, Math.floor(size / 2), tail);
    }
  }

  if (original.reserveTokens === reserveTokens && original.keepRecentTokens === keepRecentTokens) return;
  const key = `${model.provider}/${model.id}`;
  const apply = (reserveTokens: number, keepRecentTokens: number) => {
    settingsManager.applyOverrides({ compaction: { modelOverrides: { [key]: { reserveTokens, keepRecentTokens } } } });
  };
  apply(reserveTokens, keepRecentTokens);
  return () => apply(original.reserveTokens, original.keepRecentTokens);
}

// Pi emits manual compaction_start before it checks for a usable cut point.
// Only session_before_compact confirms that there are messages to summarize.
const pendingCompactions = new WeakMap<AgentSession["sessionManager"], () => void>();

export function manualCompactionPrepared(manager: AgentSession["sessionManager"]) {
  pendingCompactions.get(manager)?.();
}

/** Caller holds the session lock. Pi aborts an active prompt on manual compaction. */
export async function compactPiSession(
  session: AgentSession, instructions?: string, onStart?: () => void,
): Promise<ManualCompactionResult> {
  if (instructions != null && typeof instructions !== "string") throw new Error("压缩要求必须是文本。");
  if (session.isStreaming || session.isCompacting) throw new Error("当前对话正在处理其他任务，请稍后再压缩。");
  // Run boundaries and model changes can follow a compaction without adding any messages.
  const last = session.sessionManager.getBranch().reverse().find((entry) =>
    entry.type === "compaction" || (entry.type === "message" && entry.message.role !== "system"));
  if (!last) return { skipped: "empty" };
  if (last.type === "compaction") return { skipped: "already_compacted" };
  await bindSession(session);
  const restoreBudget = applyCompactionBudget(session);
  if (onStart) pendingCompactions.set(session.sessionManager, onStart);
  try {
    const { tokensBefore, estimatedTokensAfter } = await session.compact(instructions?.trim() || undefined);
    const entryId = getLatestCompactionEntry(session.sessionManager.getBranch())?.id;
    return { entryId, tokensBefore, estimatedTokensAfter };
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Already compacted") return { skipped: "already_compacted" };
      if (error.message === "Nothing to compact (session too small)") return { skipped: "too_short" };
    }
    throw error;
  } finally {
    pendingCompactions.delete(session.sessionManager);
    restoreBudget?.();
  }
}

type Manager = AgentSession["sessionManager"];
const captures = new WeakMap<Manager, TurnCapture>();

// Override only the filesystem operations. Pi still resolves paths, validates edits and
// serializes each file's mutations, including calls dispatched through Codemode.
export function trackedFileTools(manager: Manager) {
  const cwd = manager.getCwd();
  const writer = (id: string) => {
    const capture = captures.get(manager);
    return async (path: string, content: string) => {
      const commit = await capture?.prepare(id, path, content);
      await writeFile(path, content, "utf8");
      commit?.();
    };
  };
  const edit = createEditToolDefinition(cwd);
  const write = createWriteToolDefinition(cwd);
  edit.execute = (id, ...args) => createEditToolDefinition(cwd, { operations: {
    access: (path) => access(path, constants.R_OK | constants.W_OK),
    readFile: (path) => readFile(path),
    writeFile: writer(id),
  } }).execute(id, ...args);
  write.execute = (id, ...args) => createWriteToolDefinition(cwd, { operations: {
    mkdir: async (path) => { await mkdir(path, { recursive: true }); },
    writeFile: writer(id),
  } }).execute(id, ...args);
  // The SDK registry erases each tool's parameter-specific terminal renderer type.
  return [edit, write] as ToolDefinition[];
}

type Delivery = Pick<ConversationInput, "requestId" | "mode" | "deliveredAt">;
type PiTranscriptEvent =
  | (AgentSessionEvent & { compactionEntryId?: string; change?: ConversationTool["change"]; delivery?: Delivery })
  | { type: "prompt_queue"; queue: QueuedPrompt[] }
  | { type: "turn_changes"; record?: TurnSummary; warning?: string };

// Resolve the first prompt of the last run on the active branch. Follow-ups share
// its file change set, so a client cannot target them (or a previous run) separately.
function lastPrompt(entries: SessionEntry[], runId: string) {
  const stale = () => new Error("只能编辑最后一轮的初始消息，请刷新对话后重试。");
  let end: RunEnd | undefined;
  let user: Extract<SessionEntry, { type: "message" }> | undefined;
  let latestUser: typeof user;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "custom" && entry.customType === RUN_END) {
      if (end || user) break;
      end = entry.data as RunEnd;
      if (end?.runId !== runId) throw stale();
    }
    if (entry.type === "message" && entry.message.role === "user") {
      latestUser ??= entry;
      user = entry;
    }
    if (entry.type === "custom" && entry.customType === RUN_START) {
      if (!user || (entry.data as { runId?: string })?.runId !== runId) throw stale();
      return { user, end, start: entry };
    }
  }
  // Only plain Pi histories use an entry ID. Check for a run marker first,
  // including a run that was interrupted before it could write its end marker.
  if (!end && latestUser?.id === runId) return { user: latestUser, end, start: undefined };
  throw stale();
}

/** Run under the same session reservation as the replacement prompt. */
async function prepareEdit(session: AgentSession, edit: NonNullable<TurnPrompt["edit"]>, changes?: TurnChangeStore) {
  if (session.isStreaming || session.isCompacting) throw new Error("请等待当前任务结束后再编辑。");
  await bindSession(session);
  const manager = session.sessionManager;
  const branch = manager.getBranch();
  const { user, start, end } = lastPrompt(branch, edit.runId);
  const previous = branch[branch.length - 1].id;
  const cwd = manager.getCwd();
  const id = session.sessionId;
  if (start && !end && edit.files !== "keep") throw new Error("本轮文件变更记录不完整，请选择「不回退」继续。");
  if (edit.files === "none") {
    const record = (await changes?.list(id, cwd))?.get(edit.runId);
    if (record ? record.changes.state !== "undone" : end?.hasChanges || end?.changeWarning) {
      throw new Error("本轮文件变更状态已更新，请重新检查后发送。");
    }
  }
  if (edit.files === "undo") {
    if (!changes || end?.changeWarning) throw new Error("无法安全回退本轮文件。");
    // apply rechecks the whole set, including changes made while the dialog was open.
    await changes.apply(id, cwd, edit.runId, "undo");
  }
  async function restore() {
    try {
      if (manager.getLeafId() !== previous) {
        manager.branch(previous);
        // Persist the restored leaf even if preflight already appended a compaction.
        manager.appendCustomEntry("omnibuddy.edit-cancelled");
        session.refreshContext();
      }
    } finally {
      if (edit.files === "undo") {
        try { await changes!.apply(id, cwd, edit.runId, "redo"); }
        catch { throw new Error("消息未发送，文件已回退但未能重新应用，请检查工作区。"); }
      }
    }
  }
  try {
    const result = await session.navigateTree(user.id, { summarize: false });
    if (result.cancelled) throw new Error("已取消上下文回退。");
    // Pi selects the user's parent. Skip our invisible run marker on the new branch.
    if (start && manager.getLeafId() === start.id) {
      if (start.parentId) manager.branch(start.parentId);
      else manager.resetLeaf();
      session.refreshContext();
    }
    // Pi's session list reads the first user message across all branches.
    // Only replace a title derived from that prompt, never a fork or a named session.
    const name = manager.getSessionName();
    const first = branch.find((entry) => entry.type === "message" && entry.message.role === "user");
    const updateTitle = first === user && user.message.role === "user" && !manager.getHeader()?.parentSession
      && (!name || name === "新对话" || name === promptTitle(piPromptTitle(visibleText(user.message.content))));
    return { restore, updateTitle };
  } catch (error) {
    await restore();
    throw error;
  }
}

function promptTitle(text: string) {
  return text.replace(/[\r\n]+/g, " ").trim().slice(0, 100).trimEnd();
}

// The host may acknowledge a turn before Pi finishes streaming. With attachments,
// wait for Pi's preflight so a rejected prompt can reuse its uploaded draft.
export async function startPiPrompt(
  session: AgentSession, message: PiTurn, runId: string, aborted: () => boolean,
  onEvent: (event: PiTranscriptEvent) => void, prepared?: PreparedAttachments, changes?: TurnChangeStore,
  prepareQueuedFiles?: PrepareQueuedFiles,
) {
  const edit = message.edit && await prepareEdit(session, message.edit, changes);
  let handle;
  try {
    handle = await beginPrompt(session, message, runId, aborted, onEvent, prepared, changes, prepareQueuedFiles);
  } catch (error) {
    await edit?.restore();
    throw error;
  }
  if (edit?.updateTitle) {
    const title = promptTitle(message.prompt || message.attachments?.[0]?.name || "");
    // The replacement has already started. A title write must not undo the run.
    try { session.sessionManager.appendSessionInfo(title); }
    catch (error) { console.warn("更新对话标题失败", error); }
  }
  return handle;
}

async function beginPrompt(
  session: AgentSession, message: PiTurn, runId: string, aborted: () => boolean,
  onEvent: (event: PiTranscriptEvent) => void, prepared?: PreparedAttachments, changes?: TurnChangeStore,
  prepareQueuedFiles?: PrepareQueuedFiles,
) {
  const capture = changes?.begin(session.sessionId, session.sessionManager.getCwd(), runId);
  const queue = createPiPromptQueue(session, aborted, (queue) => onEvent({ type: "prompt_queue", queue }), toPiPrompt, prepareQueuedFiles);
  if (!prepared && !message.edit) return { updateQueue: queue.updateQueue, completion: runPiPrompt(session, message, runId, aborted, onEvent, queue, capture) };
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => { accept = resolve; });
  const buffered: PiTranscriptEvent[] = [];
  let started = false;
  const completion = runPiPrompt(session, message, runId, aborted, (event) => {
    if (started) return onEvent(event);
    // Pi can start a long automatic compaction after auth but before the user message.
    if (!message.edit && event.type === "compaction_start") accept();
    buffered.push(event);
  }, queue, capture, prepared?.files, accept);
  await Promise.race([accepted, completion.then(() => { throw new Error("消息未发送，请检查命令或重试。"); })]);
  try {
    prepared?.commit();
  } catch (error) {
    await session.abort();
    await completion.catch(() => {});
    throw error;
  }
  started = true;
  buffered.forEach(onEvent);
  return { completion, updateQueue: queue.updateQueue };
}

/** Store only the boundary. Pi already persists the ordered messages and results. */
async function runPiPrompt(
  session: AgentSession, message: PiTurn, runId: string, aborted: () => boolean,
  onEvent: (event: PiTranscriptEvent) => void, queue: ReturnType<typeof createPiPromptQueue>,
  capture?: TurnCapture, files?: PreparedAttachments["files"], onStarted?: () => void,
): Promise<AgentRunTerminalStatus> {
  let status: AgentRunTerminalStatus = "completed";
  let hasUserMessage = false;
  let restoreBudget: (() => void) | undefined;
  if (capture) captures.set(session.sessionManager, capture);
  const unsubscribe = session.subscribe((event) => {
    // The SDK queue contains expanded skills and paths. Send only the original UI prompts.
    if (event.type === "queue_update") return;
    if (event.type === "agent_start" || event.type === "compaction_start") queue.start();
    // Pi checks again between tool calls and after the final response.
    if (event.type === "turn_end" || (event.type === "compaction_end" && event.result)) {
      restoreBudget?.();
      restoreBudget = applyCompactionBudget(session);
    }
    if (event.type === "message_end") {
      if (event.message.role === "user") {
        // Pi persists the user message immediately after notifying us.
        if (hasUserMessage) {
          const item = queue.delivered(event.message);
          const delivery = { requestId: item?.requestId, mode: item?.mode, deliveredAt: Date.now() };
          session.sessionManager.appendCustomEntry(RUN_INPUT, { runId, ...delivery });
          onEvent({ ...event, delivery });
          return;
        }
        hasUserMessage = true;
        if (message.requestId) session.sessionManager.appendCustomEntry(RUN_START, { runId, requestId: message.requestId });
      }
      if (event.message.role === "assistant") status = stopStatus(event.message.stopReason);
    }
    if (event.type === "agent_settled" && event.aborted) status = "cancelled";
    if (event.type === "tool_execution_end" && capture && (event.toolName === "edit" || event.toolName === "write")) {
      const patch = event.result?.details?.patch;
      const change = capture.tool(event.toolCallId, typeof patch === "string" ? patch : undefined);
      onEvent({ ...event, change });
    } else if (event.type === "compaction_end" && event.result) {
      const compactionEntryId = getLatestCompactionEntry(session.sessionManager.getBranch())?.id;
      onEvent({ ...event, compactionEntryId });
    } else onEvent(event);
  });
  try {
    await bindSession(session);
    restoreBudget = applyCompactionBudget(session);
    if (!aborted()) {
      const { text, images } = toPiPrompt(message.prompt, files);
      await session.prompt(text, onStarted ? {
        images: images?.length ? images : undefined,
        preflightResult: (result) => { if (result === "started") onStarted?.(); },
      } : undefined);
    }
  } catch (error) {
    status = "failed";
    if (!aborted()) throw error;
  } finally {
    unsubscribe();
    restoreBudget?.();
    await queue.close();
    if (aborted()) status = "cancelled";
    const end: RunEnd = { runId, status };
    if (capture) {
      captures.delete(session.sessionManager);
      const result = await capture.finish(session.sessionFile);
      if (result.record) end.hasChanges = true;
      if (result.warning) end.changeWarning = result.warning;
      onEvent({ type: "turn_changes", ...result });
    }
    if (hasUserMessage) session.sessionManager.appendCustomEntry(RUN_END, end);
  }
  return status;
}

/** One mutable projection per host run. IPC copies snapshots, never provider objects. */
export class PiRunTranscript {
  readonly run: ConversationRun;
  compactionError?: string;
  private readonly calls = new Map<string, ConversationTool>();
  private lastStop?: StopReason;
  private receivedPrompt = false;

  constructor(id: string, { prompt, attachments, edit }: TurnPrompt, startedAt = Date.now()) {
    this.run = { id, prompt, startedAt, status: "running", steps: [] };
    if (edit) this.run.replacesRunId = edit.runId;
    if (attachments?.length) this.run.attachments = attachments;
  }

  /** Overlay the live response on a freshly read transcript. */
  mergeHistory(history: ConversationHistoryItem[]) {
    const live = this.run;
    if (live.replacesRunId) {
      const index = history.findIndex((item) => "steps" in item && item.id === live.replacesRunId);
      if (index >= 0) history.splice(index);
    }
    const last = history.at(-1);
    if (last && "steps" in last && (last.id === live.id || last.startedAt === live.startedAt
      || (!last.startedAt && last.prompt === live.prompt))) history.pop();

    // A pre-prompt compaction may already be present in the saved branch.
    while (history.length) {
      const prior = history.at(-1);
      if (!prior || "steps" in prior || !prior.result.entryId) break;
      if (!live.compactions?.some((item) => item.afterSteps === null && item.result?.entryId === prior.result.entryId)) break;
      history.pop();
    }
    history.push(live);
    return history;
  }

  private clearPendingCompaction() {
    // Overflow recovery can report a failure without another start event.
    const records = this.run.compactions;
    if (records?.length && !records.at(-1)?.result) records.pop();
  }

  private result(message: ToolResultMessage) {
    const tool = this.calls.get(message.toolCallId);
    if (!tool) return;
    tool.status = message.isError ? "failed" : "completed";
    tool.output = preview(visibleText(message.content));
    for (const nested of message.nestedCalls?.calls ?? []) {
      if (this.calls.has(nested.id)) continue;
      const child = toolPart(nested.id, nested.name, nested.arguments);
      child.status = nested.status === "ok" ? "completed" : nested.status === "error" ? "failed" : "interrupted";
      const parent = this.calls.get(nested.id.slice(0, nested.id.lastIndexOf("/"))) ?? tool;
      (parent.children ??= []).push(child);
      this.calls.set(child.id, child);
    }
  }

  setChanges(record?: TurnSummary) {
    this.run.changes = record?.changes;
    for (const tool of this.calls.values()) delete tool.change;
    for (const { id, change } of record?.tools ?? []) {
      const tool = this.calls.get(id);
      if (tool) tool.change = change;
    }
  }

  accept(payload: unknown): "run" | "step" | "context_changed" | "queue" | undefined {
    const event = payload as PiTranscriptEvent;
    const steps = this.run.steps;
    if (event.type === "prompt_queue") {
      this.run.queue = event.queue;
      return "queue";
    }
    if (event.type === "turn_changes") {
      this.setChanges(event.record);
      this.run.changeWarning = event.warning;
      return;
    }
    if (event.type === "message_start" || event.type === "message_update" || event.type === "message_end") {
      const { message } = event;
      if (message.role === "user" && event.type === "message_end") {
        const display = displayPrompt(visibleText(message.content));
        if (this.receivedPrompt) {
          const delivery = event.delivery ?? { deliveredAt: message.timestamp };
          if (delivery.requestId) this.run.queue = this.run.queue?.filter((item) => item.requestId !== delivery.requestId);
          (this.run.inputs ??= []).push({
            ...display, ...delivery, afterSteps: steps.length, afterCompactions: this.run.compactions?.length ?? 0,
          });
          this.lastStop = undefined;
          return "run";
        }
        this.receivedPrompt = true;
        this.run.startedAt = message.timestamp;
        this.run.skill = display.skill;
        if (!this.run.attachments && (!this.run.prompt || display.skill)) {
          this.run.prompt = display.prompt;
          this.run.attachments = display.attachments;
        }
        return "run";
      }
      if (message.role === "toolResult" && event.type === "message_end") {
        this.result(message);
        return steps.length ? "step" : undefined;
      }
      if (message.role !== "assistant") return;
      // Pi updates contain the full in-progress response, not just the newest block.
      const step: ConversationStep = { parts: assistantParts(message), streaming: event.type !== "message_end" };
      if (steps.at(-1)?.streaming) steps[steps.length - 1] = step;
      else steps.push(step);
      if (!step.streaming) {
        this.lastStop = message.stopReason;
        for (const part of step.parts) if (part.type === "tool") this.calls.set(part.id, part);
      }
      return "step";
    }
    if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
      let tool = this.calls.get(event.toolCallId);
      if (!tool && event.type === "tool_execution_start" && event.parentToolCallId) {
        const parent = this.calls.get(event.parentToolCallId);
        if (!parent) return;
        tool = toolPart(event.toolCallId, event.toolName, event.args);
        (parent.children ??= []).push(tool);
        this.calls.set(tool.id, tool);
      }
      if (!tool) return;
      tool.status = event.type === "tool_execution_end" ? event.isError ? "failed" : "completed" : "running";
      if (event.type === "tool_execution_update") tool.output = preview(visibleText(event.partialResult?.content));
      if (event.type === "tool_execution_end") {
        tool.output = preview(visibleText(event.result?.content));
        if (event.change) tool.change = event.change;
      }
      return "step";
    }
    if ((event.type === "compaction_start" || event.type === "compaction_end") && event.reason !== "manual") {
      this.clearPendingCompaction();
      const compactions = this.run.compactions ??= [];
      const afterSteps = this.receivedPrompt || steps.length ? steps.length : null;
      this.compactionError = undefined;
      if (event.type === "compaction_start") compactions.push({ afterSteps });
      else if (!event.aborted && event.result) {
        const { tokensBefore, estimatedTokensAfter } = event.result;
        compactions.push({ afterSteps, result: { entryId: event.compactionEntryId, tokensBefore, estimatedTokensAfter } });
      } else if (!event.aborted && event.errorMessage) this.compactionError = preview(event.errorMessage, 512);
      return "context_changed";
    }
    if (event.type === "turn_end" || event.type === "compaction_end" || event.type === "session_info_changed") {
      this.compactionError = undefined;
      return "context_changed";
    }
  }

  /** Without a run boundary, a lone prompt or trailing tool turn may have been interrupted. */
  finishLegacy(at: number): ConversationRun {
    if (!this.run.steps.length) {
      // The prompt's own timestamp is not a completion time.
      this.run.status = "interrupted";
      return this.run;
    }
    return this.finish(this.lastStop === "toolUse" ? "interrupted" : "completed", at);
  }

  finish(status: AgentRunTerminalStatus, at = Date.now()): ConversationRun {
    this.clearPendingCompaction();
    delete this.run.queue;
    const last = this.run.steps.at(-1);
    this.run.status = status === "completed" ? stopStatus(this.lastStop) : status;
    if (this.run.status === "completed" && last?.streaming) this.run.status = "interrupted";
    this.run.finishedAt = at;
    if (last?.streaming) {
      last.streaming = false;
      for (const part of last.parts) if (part.type === "tool") this.calls.set(part.id, part);
    }
    for (const tool of this.calls.values()) {
      if (this.run.status === "cancelled" && tool.status === "failed" && tool.output === "Operation aborted") {
        tool.status = "cancelled";
        tool.output = undefined;
      }
      if (tool.status !== "queued" && tool.status !== "running") continue;
      tool.status = this.run.status === "cancelled" ? "cancelled" : "interrupted";
      if (this.run.status === "completed") this.run.status = "interrupted";
    }
    return this.run;
  }
}

export function readPiRuns(entries: SessionEntry[], changes?: ReadonlyMap<string, TurnSummary>): ConversationHistoryItem[] {
  const history: ConversationHistoryItem[] = [];
  let byId: Map<string, SessionEntry> | undefined;
  let current: PiRunTranscript | undefined;
  let start: { runId: string; requestId: string } | undefined;
  let delivery: Delivery | undefined;
  let lastAt = 0;
  function finishUnclosed() {
    if (!current) return;
    // A marked turn without its matching end was cut short, even after the last tool result.
    if (current.run.requestId) {
      const interrupted = current.finish("interrupted");
      interrupted.changeWarning = "本轮文件变更记录不完整。";
      delete interrupted.finishedAt; // No reliable completion timestamp survived the process.
      history.push(interrupted);
    } else {
      history.push(current.finishLegacy(lastAt));
    }
    current = undefined;
  }
  for (const entry of entries) {
    if (entry.type === "compaction") {
      // Pi records both automatic and manual compactions. Project at this entry
      // so later messages and later summaries cannot change its token estimate.
      byId ??= new Map(entries.map((item) => [item.id, item]));
      const { messages } = buildSessionProjection(entries, entry.id, byId);
      const estimatedTokensAfter = messages.reduce((sum, message) => sum + estimateTokens(message), 0);
      const result = { entryId: entry.id, tokensBefore: entry.tokensBefore, estimatedTokensAfter };
      if (current) {
        (current.run.compactions ??= []).push({ afterSteps: current.run.steps.length, result });
      } else {
        history.push({ type: "compaction", result });
      }
      continue;
    }
    if (entry.type === "custom" && entry.customType === RUN_START) {
      const data = entry.data as typeof start;
      if (typeof data?.runId !== "string" || typeof data.requestId !== "string") continue;
      finishUnclosed();
      delivery = undefined;
      start = data;
      continue;
    }
    if (entry.type === "custom" && entry.customType === RUN_INPUT && current) {
      const data = entry.data as (Delivery & { runId: string }) | undefined;
      if (data?.runId === current.run.id) {
        delivery = { requestId: data.requestId, mode: data.mode, deliveredAt: data.deliveredAt };
      }
      continue;
    }
    if (entry.type === "custom" && entry.customType === RUN_END && current) {
      const end = entry.data as RunEnd | undefined;
      if (!end?.runId || !end.status) continue;
      if (current.run.requestId && current.run.id !== end.runId) continue;
      current.run.id = end.runId;
      if (changes) current.setChanges(changes.get(end.runId));
      current.run.changeWarning = end.changeWarning ?? (end.hasChanges && !current.run.changes ? "本轮文件变更记录已过期。" : undefined);
      history.push(current.finish(end.status, Date.parse(entry.timestamp)));
      current = undefined;
      delivery = undefined;
      continue;
    }
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "user" && !delivery) {
      finishUnclosed();
      current = new PiRunTranscript(start?.runId ?? entry.id, { prompt: "" }, message.timestamp);
      if (start) current.run.requestId = start.requestId;
      start = undefined;
    } else if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult") continue;
    lastAt = Date.parse(entry.timestamp);
    current ??= new PiRunTranscript(entry.id, { prompt: "" }, message.timestamp);
    current.accept({ type: "message_end", message, delivery });
    delivery = undefined;
  }
  finishUnclosed();
  return history;
}
