import { BrowserWindow, ipcMain } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import type { ConversationSummary } from "@omnibuddy/contracts";
import { createPiSessionRecord, listPiSessions } from "@omnibuddy/agent-pi";
import { CONVERSATION_CREATE_CHANNEL, CONVERSATION_LIST_CHANNEL } from "../shared/ipc";
import { ProjectDirectories } from "./project-directories";

function assertOwningWindow(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Conversation request requires the owning window's main frame");
  }
}

function toConversationSummary(
  session: Awaited<ReturnType<typeof listPiSessions>>[number],
): ConversationSummary {
  return {
    id: session.id,
    cwd: session.cwd,
    title: session.name || session.firstMessage || "新对话",
    createdAt: session.created.getTime(),
    modifiedAt: session.modified.getTime(),
  };
}

/** Register local Pi conversation operations for the renderer. */
export function registerConversationHandlers(
  dailyCwd: string,
  piAgentDir: string,
  projectFilePath: string,
): void {
  const projects = new ProjectDirectories(projectFilePath, piAgentDir);

  async function resolveCwd(projectId?: string): Promise<string> {
    if (!projectId) return dailyCwd;
    const project = (await projects.list()).find((candidate) => candidate.id === projectId);
    if (!project) throw new Error("项目不存在");
    return project.path;
  }

  ipcMain.handle(CONVERSATION_LIST_CHANNEL, async (event, projectId?: unknown): Promise<ConversationSummary[]> => {
    assertOwningWindow(event);
    if (projectId !== undefined && typeof projectId !== "string") throw new Error("项目参数无效");
    const cwd = await resolveCwd(projectId);
    const sessions = await listPiSessions({ cwd, agentDir: piAgentDir });
    return sessions.map(toConversationSummary);
  });
  ipcMain.handle(CONVERSATION_CREATE_CHANNEL, async (event, projectId?: unknown): Promise<ConversationSummary> => {
    assertOwningWindow(event);
    if (projectId !== undefined && typeof projectId !== "string") throw new Error("项目参数无效");
    const cwd = await resolveCwd(projectId);
    return toConversationSummary(await createPiSessionRecord({ cwd, agentDir: piAgentDir }));
  });
}
