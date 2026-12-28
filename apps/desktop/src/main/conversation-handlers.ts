import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import type { AgentEventEnvelope, AgentRunRequest, ConversationEvent, ConversationSummary, ConversationUpdate } from "@omnibuddy/contracts";
import { openAttachmentStore } from "@omnibuddy/project-store/attachments";
import { ATTACHMENT_METHODS, attachmentPolicy, parseAgentPrompt, type AttachmentControls, type AttachmentDraft } from "@omnibuddy/contracts";
import { createPiSessionRecord, findPiSessionFile, listAllPiSessions, listPiSessionMessages, listPiSessions, PiAgentRunner, piPromptTitle, PiRunTranscript, type PiSessionRecord } from "@omnibuddy/agent-pi";
import {
  ATTACHMENT_CHANNEL,
  CONVERSATION_ABORT_CHANNEL,
  CONVERSATION_CREATE_CHANNEL,
  CONVERSATION_HISTORY_CHANNEL,
  CONVERSATION_EVENT_CHANNEL,
  CONVERSATION_LIST_CHANNEL,
  CONVERSATION_UPDATE_CHANNEL,
  CONVERSATION_REMOVE_CHANNEL,
  CONVERSATION_LIST_MODELS_CHANNEL,
  CONVERSATION_GET_MODEL_SETTINGS_CHANNEL,
  CONVERSATION_SET_MODEL_SETTINGS_CHANNEL,
  CONVERSATION_GET_CONTEXT_USAGE_CHANNEL,
  CONVERSATION_COMPACT_CHANNEL,
  CONVERSATION_START_CHANNEL,
} from "../shared/ipc.js";
import type { ProjectDirectories } from "./project-directories.js";
import { RemoteHostManager } from "./remote-host-manager.js";

function assertOwningWindow(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Conversation request requires the owning window's main frame");
  }
}

function isPathWithinDirectory(directory: string, candidate: string): boolean {
  const relativePath = relative(resolve(directory), resolve(candidate));
  return relativePath === ""
    || (!isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(`..${sep}`));
}

function isDailyConversationCwd(cwd: string, dailyCwd: string): boolean {
  return relative(resolve(dailyCwd), resolve(cwd)) === ""
    || isPathWithinDirectory(join(dailyCwd, "workspaces"), cwd);
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name}不能为空`);
  return value;
}

function sendConversationEvent(event: IpcMainInvokeEvent, value: ConversationEvent): void {
  if (event.sender.isDestroyed()) return;
  try {
    event.sender.send(CONVERSATION_EVENT_CHANNEL, value);
  } catch (error) {
    console.warn("Unable to deliver conversation event to a closed window:", error);
  }
}

function toConversationSummary(
  session: PiSessionRecord | Awaited<ReturnType<typeof listPiSessions>>[number],
  hostId?: string,
): ConversationSummary {
  return {
    id: session.id,
    cwd: session.cwd,
    ...(hostId ? { hostId } : {}),
    title: session.name || piPromptTitle(session.firstMessage) || "新对话",
    createdAt: session.created.getTime(),
    modifiedAt: session.modified.getTime(),
  };
}

/** Register local and SSH-hosted Pi conversation operations for the renderer. */
export function registerConversationHandlers(
  dailyCwd: string,
  piAgentDir: string,
  resourceAgentDir: string,
  builtinSkillsDir: string,
  projects: ProjectDirectories,
  remoteHosts: RemoteHostManager,
): { dispose(): Promise<void>; invalidateModelSettings(): Promise<void>; invalidateResources(): Promise<void> } {
  // Pi lazily persists local sessions. Keep the binding available until its first message.
  const created = new Map<string, string>();
  const attachments = openAttachmentStore(projects.db, join(projects.home, "attachments"), attachmentPolicy, async ({ sessionId, cwd }) => {
    if (created.get(sessionId) !== cwd && !findPiSessionFile({ agentDir: piAgentDir, cwd }, sessionId)) {
      throw new Error("会话不存在或与工作目录不匹配。");
    }
  });
  ipcMain.handle(ATTACHMENT_CHANNEL, async (event, method: keyof AttachmentControls, input: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    if (!ATTACHMENT_METHODS.includes(method)) throw new Error("附件操作无效。");
    if (hostId !== undefined) return remoteHosts.attachment(requiredString(hostId, "主机 ID"), method, input);
    return Reflect.apply(attachments.controls[method], attachments.controls, [input]);
  });
  const localRunner = new PiAgentRunner((_, cwd) => ({
    cwd,
    agentDir: piAgentDir,
    resourcesDir: resourceAgentDir,
    builtinSkillsDir,
  }), attachments.prepare);
  const activeRuns = new Map<string, { hostId?: string; sessionId: string; transcript: PiRunTranscript }>();

  function resolveCwd(projectId: string): string {
    const project = projects.get(projectId);
    if (project.hostId) throw new Error("请选择对应的 SSH 主机。");
    return project.path;
  }

  ipcMain.handle(CONVERSATION_LIST_MODELS_CHANNEL, async (event, cwd?: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    if (hostId !== undefined) return remoteHosts.listModels(requiredString(hostId, "主机 ID"), requiredString(cwd, "工作目录"));
    return localRunner.listModels(typeof cwd === "string" ? cwd : "");
  });
  ipcMain.handle(CONVERSATION_GET_MODEL_SETTINGS_CHANNEL, async (event, sessionId: unknown, cwd: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    return hostId === undefined
      ? localRunner.getModelSettings(id, workingDirectory)
      : remoteHosts.getModelSettings(requiredString(hostId, "主机 ID"), workingDirectory, id);
  });
  ipcMain.handle(CONVERSATION_SET_MODEL_SETTINGS_CHANNEL, async (event, sessionId: unknown, cwd: unknown, settings: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    const selection = parseModelSelection(settings);
    const host = hostId === undefined ? undefined : requiredString(hostId, "主机 ID");
    if (host) await remoteHosts.setModelSettings(host, workingDirectory, id, selection);
    else await localRunner.setModelSettings(id, workingDirectory, selection);
    sendConversationEvent(event, { type: "context_changed", sessionId: id, hostId: host });
  });
  ipcMain.handle(CONVERSATION_GET_CONTEXT_USAGE_CHANNEL, async (event, sessionId: unknown, cwd: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    return hostId === undefined
      ? localRunner.getContextUsage(id, workingDirectory)
      : remoteHosts.getContextUsage(requiredString(hostId, "主机 ID"), workingDirectory, id);
  });
  ipcMain.handle(CONVERSATION_COMPACT_CHANNEL, async (event, sessionId: unknown, cwd: unknown, instructions?: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    const host = hostId === undefined ? undefined : requiredString(hostId, "主机 ID");
    if (instructions !== undefined && typeof instructions !== "string") throw new Error("压缩要求必须是文本。");
    const onStart = () => sendConversationEvent(event, { type: "manual_compaction_start", sessionId: id, hostId: host });
    const result = host
      ? await remoteHosts.compact(host, workingDirectory, id, instructions, onStart)
      : await localRunner.compact(id, workingDirectory, instructions, onStart);
    if ("skipped" in result) return result;
    sendConversationEvent(event, { type: "context_changed", sessionId: id, hostId: host, manualCompaction: result });
    return result;
  });

  ipcMain.handle(CONVERSATION_LIST_CHANNEL, async (event, projectId?: unknown, hostId?: unknown, remoteCwd?: unknown): Promise<ConversationSummary[]> => {
    assertOwningWindow(event);
    if (projectId !== undefined && typeof projectId !== "string") throw new Error("项目参数无效");
    if (hostId !== undefined) {
      const id = requiredString(hostId, "主机 ID");
      const cwd = requiredString(remoteCwd, "远端项目目录");
      return (await remoteHosts.listSessions(id, cwd)).map((value) => ({ ...(value as ConversationSummary), hostId: id }));
    }
    if (!projectId) {
      const sessions = (await listAllPiSessions(piAgentDir))
        .filter((session) => isDailyConversationCwd(session.cwd, dailyCwd));
      const sessionsById = new Map<string, typeof sessions[number]>();
      for (const session of sessions) {
        const existing = sessionsById.get(session.id);
        if (!existing
          || session.messageCount > existing.messageCount
          || (session.messageCount === existing.messageCount
            && session.modified.getTime() > existing.modified.getTime())) {
          sessionsById.set(session.id, session);
        }
      }
      return [...sessionsById.values()]
        .sort((left, right) => right.modified.getTime() - left.modified.getTime())
        .map((session) => projects.conversations.apply(toConversationSummary(session)));
    }
    const cwd = resolveCwd(projectId);
    const sessions = await listPiSessions({ cwd, agentDir: piAgentDir });
    return sessions.map((session) => projects.conversations.apply(toConversationSummary(session)));
  });

  ipcMain.handle(CONVERSATION_CREATE_CHANNEL, async (event, projectId?: unknown, hostId?: unknown, remoteCwd?: unknown, reservation?: AttachmentDraft): Promise<ConversationSummary> => {
    assertOwningWindow(event);
    if (projectId !== undefined && typeof projectId !== "string") throw new Error("项目参数无效");
    if (hostId !== undefined) {
      const id = requiredString(hostId, "主机 ID");
      const cwd = requiredString(remoteCwd, "远端项目目录");
      return { ...(await remoteHosts.createSession(id, cwd, reservation) as ConversationSummary), hostId: id };
    }
    return attachments.create(reservation, async (sessionId) => {
      const cwd = projectId ? resolveCwd(projectId) : join(dailyCwd, "workspaces", sessionId);
      if (!projectId) await mkdir(cwd, { recursive: true });
      const summary = toConversationSummary(await createPiSessionRecord({ cwd, agentDir: piAgentDir }, sessionId));
      created.set(sessionId, summary.cwd);
      return summary;
    });
  });

  ipcMain.handle(CONVERSATION_UPDATE_CHANNEL, async (event, sessionId: unknown, cwd: unknown, changes: ConversationUpdate, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    if (hostId !== undefined) {
      return remoteHosts.updateSession(requiredString(hostId, "主机 ID"), workingDirectory, id, changes);
    }
    if (!findPiSessionFile({ agentDir: piAgentDir, cwd: workingDirectory }, id)) {
      throw new Error("会话不存在或与工作目录不匹配。");
    }
    projects.conversations.update(id, workingDirectory, changes);
  });

  ipcMain.handle(CONVERSATION_REMOVE_CHANNEL, async (event, sessionId: unknown, cwd: unknown, hostId?: unknown): Promise<void> => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    if (hostId !== undefined) {
      await remoteHosts.removeSession(requiredString(hostId, "主机 ID"), workingDirectory, id);
      return;
    }
    await localRunner.removeSession(id, workingDirectory);
    created.delete(id);
    attachments.remove(id, workingDirectory);
    projects.conversations.remove(id, workingDirectory);
  });

  ipcMain.handle(CONVERSATION_HISTORY_CHANNEL, async (event, sessionId: unknown, cwd: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    const active = [...activeRuns.values()].find((item) => item.hostId === hostId && item.sessionId === id);
    const runs = hostId !== undefined
      ? await remoteHosts.getSessionHistory(requiredString(hostId, "主机 ID"), workingDirectory, id)
      : await listPiSessionMessages({ cwd: workingDirectory, agentDir: piAgentDir }, id);
    return active ? active.transcript.mergeHistory(runs) : runs;
  });

  ipcMain.handle(CONVERSATION_START_CHANNEL, async (event, value: unknown): Promise<{ runId: string }> => {
    assertOwningWindow(event);
    if (!value || typeof value !== "object") throw new Error("对话参数无效");
    const input = value as Record<string, unknown>;
    const request: AgentRunRequest = {
      sessionId: requiredString(input.sessionId, "会话 ID"),
      requestId: randomUUID(),
      cwd: requiredString(input.cwd, "工作目录"),
      ...parseAgentPrompt(input.prompt, input.attachments),
    };
    const hostId = input.hostId === undefined ? undefined : requiredString(input.hostId, "主机 ID");
    const model = input.model === undefined ? undefined : parseModelSelection(input.model);
    const origin = { sessionId: request.sessionId, hostId };
    let transcript: PiRunTranscript | undefined;
    function start(runId: string) {
      const projection = new PiRunTranscript(runId, request);
      sendConversationEvent(event, { ...origin, runId, type: "run", run: projection.run });
      return projection;
    }
    // Some providers start streaming before startTurn resolves.
    const onEvent = ({ runId, payload }: AgentEventEnvelope) => {
      transcript ??= start(runId);
      const type = transcript.accept(payload);
      const { run } = transcript;
      if (type === "step") {
        const index = run.steps.length - 1;
        sendConversationEvent(event, { ...origin, runId, type, index, step: run.steps[index] });
      } else if (type === "run") sendConversationEvent(event, { ...origin, runId, type, run });
      else if (type === "context_changed") sendConversationEvent(event, {
        ...origin, runId, type, compactions: run.compactions, compactionError: transcript.compactionError,
      });
    };
    const turn = { ...request, model };
    const handle = hostId ? await remoteHosts.startTurn(hostId, turn, onEvent) : await localRunner.startTurn(turn, onEvent);
    const projection = transcript ??= start(handle.runId);
    activeRuns.set(handle.runId, { ...origin, transcript: projection });
    void handle.completion
      .catch(() => "failed" as const)
      .then((status) => sendConversationEvent(event, {
        ...origin, runId: handle.runId, type: "run", run: projection.finish(status),
      }))
      .finally(() => {
        activeRuns.delete(handle.runId);
        if (!hostId && created.has(request.sessionId) && findPiSessionFile({ agentDir: piAgentDir, cwd: request.cwd }, request.sessionId)) {
          created.delete(request.sessionId);
        }
      });
    return { runId: handle.runId };
  });

  ipcMain.handle(CONVERSATION_ABORT_CHANNEL, async (event, value: unknown): Promise<void> => {
    assertOwningWindow(event);
    const runId = requiredString(value, "任务 ID");
    const active = activeRuns.get(runId);
    if (!active) throw new Error("任务已结束或不存在。");
    if (active.hostId) await remoteHosts.abort(runId);
    else await localRunner.abort(runId);
  });

  return {
    dispose() { attachments.close(); return localRunner.dispose(); },
    invalidateModelSettings: () => localRunner.invalidateModelSettings(),
    invalidateResources: () => localRunner.invalidateResources(),
  };
}

function parseModelSelection(value: unknown): import("@omnibuddy/contracts").AgentModelSelection {
  if (!value || typeof value !== "object") throw new Error("模型设置无效。");
  const record = value as Record<string, unknown>;
  const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  if (typeof record.providerId !== "string" || typeof record.modelId !== "string" || !levels.includes(String(record.thinkingLevel))) {
    throw new Error("模型设置无效。");
  }
  return { providerId: record.providerId, modelId: record.modelId, thinkingLevel: record.thinkingLevel as import("@omnibuddy/contracts").AgentThinkingLevel };
}
