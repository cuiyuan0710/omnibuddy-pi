import { parseSkillBlock, type AgentSession, type AgentSessionEvent, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, StopReason, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentRunTerminalStatus, ConversationPart, ConversationRun, ConversationStep, ConversationTool } from "@omnibuddy/contracts";

// Also shipped to the standalone worker. Keep this module compatible with Node's type stripping.
export const RUN_START = "omnibuddy.run-start";
const RUN_END = "omnibuddy.run-end";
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

/** Store only the boundary; Pi already persists the ordered messages and results. */
export async function runPiPrompt(
  session: AgentSession, prompt: string, runId: string, aborted: () => boolean,
  onEvent: (event: AgentSessionEvent) => void,
): Promise<AgentRunTerminalStatus> {
  let status: AgentRunTerminalStatus = "completed";
  let hasUserMessage = false;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_end") {
      if (event.message.role === "user") hasUserMessage = true;
      if (event.message.role === "assistant") status = stopStatus(event.message.stopReason);
    }
    if (event.type === "agent_settled" && event.aborted) status = "cancelled";
    onEvent(event);
  });
  try {
    if (!boundSessions.has(session)) {
      await session.bindExtensions({});
      boundSessions.add(session);
    }
    if (!aborted()) await session.prompt(prompt);
  } catch (error) {
    status = "failed";
    if (!aborted()) throw error;
  } finally {
    unsubscribe();
    if (aborted()) status = "cancelled";
    if (hasUserMessage) session.sessionManager.appendCustomEntry(RUN_END, { runId, status });
  }
  return status;
}

/** One mutable projection per host run. IPC copies snapshots, never provider objects. */
export class PiRunTranscript {
  readonly run: ConversationRun;
  private readonly calls = new Map<string, ConversationTool>();
  private lastStop?: StopReason;

  constructor(id: string, prompt: string, startedAt = Date.now()) {
    this.run = { id, prompt, startedAt, status: "running", steps: [] };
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

  accept(payload: unknown): "run" | "step" | "context_changed" | undefined {
    const event = payload as AgentSessionEvent;
    const steps = this.run.steps;
    if (event.type === "message_start" || event.type === "message_update" || event.type === "message_end") {
      const { message } = event;
      if (message.role === "user" && event.type === "message_end") {
        const text = visibleText(message.content);
        const skill = parseSkillBlock(text);
        this.run.startedAt = message.timestamp;
        this.run.skill = skill?.name;
        if (skill) this.run.prompt = `/skill:${skill.name}${skill.userMessage ? ` ${skill.userMessage}` : ""}`;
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
      if (event.type === "tool_execution_end") tool.output = preview(visibleText(event.result?.content));
      return "step";
    }
    if (event.type === "turn_end" || event.type === "compaction_end" || event.type === "session_info_changed") return "context_changed";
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

export function readPiRuns(entries: SessionEntry[]): ConversationRun[] {
  const runs: ConversationRun[] = [];
  let current: PiRunTranscript | undefined;
  let start: { runId: string; requestId: string } | undefined;
  let lastAt = 0;
  function finishUnclosed() {
    if (!current) return;
    // A marked turn without its matching end was cut short, even after the last tool result.
    if (current.run.requestId) {
      const interrupted = current.finish("interrupted");
      delete interrupted.finishedAt; // No reliable completion timestamp survived the process.
      runs.push(interrupted);
    } else {
      runs.push(current.finishLegacy(lastAt));
    }
    current = undefined;
  }
  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === RUN_START) {
      const data = entry.data as typeof start;
      if (typeof data?.runId !== "string" || typeof data.requestId !== "string") continue;
      finishUnclosed();
      start = data;
      continue;
    }
    if (entry.type === "custom" && entry.customType === RUN_END && current) {
      const end = entry.data as { runId: string; status: AgentRunTerminalStatus } | undefined;
      if (!end?.runId || !end.status) continue;
      if (current.run.requestId && current.run.id !== end.runId) continue;
      current.run.id = end.runId;
      runs.push(current.finish(end.status, Date.parse(entry.timestamp)));
      current = undefined;
      continue;
    }
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "user") {
      finishUnclosed();
      current = new PiRunTranscript(start?.runId ?? entry.id, visibleText(message.content), message.timestamp);
      if (start) current.run.requestId = start.requestId;
      start = undefined;
    } else if (message.role !== "assistant" && message.role !== "toolResult") continue;
    lastAt = Date.parse(entry.timestamp);
    current ??= new PiRunTranscript(entry.id, "", message.timestamp);
    current.accept({ type: "message_end", message });
  }
  finishUnclosed();
  return runs;
}
