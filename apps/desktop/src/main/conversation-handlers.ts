import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import type { AgentRunRequest, ConversationSummary } from "@omnibuddy/contracts";
import { createPiSessionRecord, listAllPiSessions, listPiSessionMessages, listPiSessions, PiAgentRunner, type PiSessionRecord } from "@omnibuddy/agent-pi";
import {
  CONVERSATION_ABORT_CHANNEL,
  CONVERSATION_CREATE_CHANNEL,
  CONVERSATION_HISTORY_CHANNEL,
  CONVERSATION_EVENT_CHANNEL,
  CONVERSATION_LIST_CHANNEL,
  CONVERSATION_REMOVE_CHANNEL,
  CONVERSATION_LIST_MODELS_CHANNEL,
  CONVERSATION_GET_MODEL_SETTINGS_CHANNEL,
  CONVERSATION_SET_MODEL_SETTINGS_CHANNEL,
  CONVERSATION_GET_CONTEXT_USAGE_CHANNEL,
  CONVERSATION_START_CHANNEL,
} from "../shared/ipc.js";
import { ProjectDirectories } from "./project-directories.js";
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

function sendConversationEvent(event: IpcMainInvokeEvent, value: unknown): void {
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
    title: session.name || session.firstMessage || "新对话",
    createdAt: session.created.getTime(),
    modifiedAt: session.modified.getTime(),
  };
}

/** Register local and SSH-hosted Pi conversation operations for the renderer. */
export function registerConversationHandlers(
  dailyCwd: string,
  piAgentDir: string,
  projectFilePath: string,
  remoteHosts: RemoteHostManager,
): { dispose(): void; invalidateModelSettings(): void } {
  const projects = new ProjectDirectories(projectFilePath);
  const localRunner = new PiAgentRunner((_, cwd) => ({ cwd, agentDir: piAgentDir }));
  const activeRuns = new Map<string, { hostId?: string; runner?: PiAgentRunner }>();

  async function resolveCwd(projectId?: string): Promise<string> {
    if (!projectId) return dailyCwd;
    const project = (await projects.list()).find((candidate) => candidate.id === projectId);
    if (!project) throw new Error("项目不存在");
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
    if (hostId === undefined) return localRunner.setModelSettings(id, workingDirectory, selection);
    return remoteHosts.setModelSettings(requiredString(hostId, "主机 ID"), workingDirectory, id, selection);
  });
  ipcMain.handle(CONVERSATION_GET_CONTEXT_USAGE_CHANNEL, async (event, sessionId: unknown, cwd: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    return hostId === undefined
      ? localRunner.getContextUsage(id, workingDirectory)
      : remoteHosts.getContextUsage(requiredString(hostId, "主机 ID"), workingDirectory, id);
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
        .map((session) => toConversationSummary(session));
    }
    const cwd = await resolveCwd(projectId);
    const sessions = await listPiSessions({ cwd, agentDir: piAgentDir });
    return sessions.map((session) => toConversationSummary(session));
  });

  ipcMain.handle(CONVERSATION_CREATE_CHANNEL, async (event, projectId?: unknown, hostId?: unknown, remoteCwd?: unknown): Promise<ConversationSummary> => {
    assertOwningWindow(event);
    if (projectId !== undefined && typeof projectId !== "string") throw new Error("项目参数无效");
    if (hostId !== undefined) {
      const id = requiredString(hostId, "主机 ID");
      const cwd = requiredString(remoteCwd, "远端项目目录");
      return { ...(await remoteHosts.createSession(id, cwd) as ConversationSummary), hostId: id };
    }
    if (!projectId) {
      const sessionId = randomUUID();
      const cwd = join(dailyCwd, "workspaces", sessionId);
      await mkdir(cwd, { recursive: true });
      return toConversationSummary(await createPiSessionRecord({ cwd, agentDir: piAgentDir }, sessionId));
    }
    const cwd = await resolveCwd(projectId);
    return toConversationSummary(await createPiSessionRecord({ cwd, agentDir: piAgentDir }));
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
  });

  ipcMain.handle(CONVERSATION_HISTORY_CHANNEL, async (event, sessionId: unknown, cwd: unknown, hostId?: unknown) => {
    assertOwningWindow(event);
    const id = requiredString(sessionId, "会话 ID");
    const workingDirectory = requiredString(cwd, "工作目录");
    if (hostId !== undefined) {
      const remoteHostId = requiredString(hostId, "主机 ID");
      return remoteHosts.getSessionHistory(remoteHostId, workingDirectory, id);
    }
    return listPiSessionMessages({ cwd: workingDirectory, agentDir: piAgentDir }, id);
  });

  ipcMain.handle(CONVERSATION_START_CHANNEL, async (event, value: unknown): Promise<{ runId: string }> => {
    assertOwningWindow(event);
    if (!value || typeof value !== "object") throw new Error("对话参数无效");
    const input = value as Record<string, unknown>;
    const request: AgentRunRequest = {
      sessionId: requiredString(input.sessionId, "会话 ID"),
      requestId: randomUUID(),
      cwd: requiredString(input.cwd, "工作目录"),
      prompt: requiredString(input.prompt, "消息内容"),
    };
    const hostId = input.hostId === undefined ? undefined : requiredString(input.hostId, "主机 ID");
    const model = input.model === undefined ? undefined : parseModelSelection(input.model);
    const handle = hostId
      ? await remoteHosts.startTurn(hostId, { ...request, ...(model ? { model } : {}) }, (agentEvent) => sendConversationEvent(event, agentEvent))
      : await localRunner.startTurn({ ...request, ...(model ? { model } : {}) }, (agentEvent) => sendConversationEvent(event, agentEvent));
    activeRuns.set(handle.runId, hostId ? { hostId } : { runner: localRunner });
    void handle.completion
      .then((status) => sendConversationEvent(event, {
        sessionId: request.sessionId,
        ...(hostId ? { hostId } : {}),
        payload: { type: "omnibuddy_run_end", status },
      }))
      .catch((error: unknown) => sendConversationEvent(event, {
        sessionId: request.sessionId,
        ...(hostId ? { hostId } : {}),
        payload: { type: "omnibuddy_run_end", status: "failed", error: error instanceof Error ? error.message : String(error) },
      }))
      .finally(() => activeRuns.delete(handle.runId));
    return { runId: handle.runId };
  });

  ipcMain.handle(CONVERSATION_ABORT_CHANNEL, async (event, value: unknown): Promise<void> => {
    assertOwningWindow(event);
    const runId = requiredString(value, "任务 ID");
    const active = activeRuns.get(runId);
    if (!active) throw new Error("任务已结束或不存在。");
    if (active.hostId) await remoteHosts.abort(runId);
    else await (active.runner ?? localRunner).abort(runId);
  });

  return {
    dispose: () => localRunner.dispose(),
    invalidateModelSettings: () => localRunner.invalidateModelSettings(),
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
