import { BrowserWindow, ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { GitReviewRequest, WorkspaceFileRange, WorkspaceFileScope, WorkspaceSearchOptions } from "@omnibuddy/contracts";
import { workspaceFiles } from "@omnibuddy/project-store/workspace-files";
import { readGitReview } from "@omnibuddy/turn-changes";
import {
  FILE_CHANGE_CHANNEL, FILE_GIT_CHANNEL, FILE_GIT_REVIEW_CHANNEL, FILE_LIST_CHANNEL, FILE_MEDIA_OPEN_CHANNEL, FILE_DOCUMENT_RANGE_CHANNEL,
  FILE_PREVIEW_CHANNEL, FILE_REVEAL_CHANNEL, FILE_SEARCH_CHANNEL, FILE_WATCH_CHANNEL,
} from "../shared/ipc";
import type { ProjectDirectories } from "./project-directories";
import type { RemoteHostManager } from "./remote-host-manager";
import { openMediaStream, registerMediaProtocol } from "./workspace-media";

function assertOwningWindow(event: IpcMainInvokeEvent | IpcMainEvent) {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("文件请求必须来自主窗口");
  }
}

export function registerWorkspaceFileHandlers(projects: ProjectDirectories, dailyCwd: string, hosts: RemoteHostManager) {
  const daily = join(realpathSync(dailyCwd), "workspaces");
  function reader(scope: WorkspaceFileScope): ReturnType<typeof workspaceFiles> | ReturnType<RemoteHostManager["workspaceFiles"]> {
    if (scope?.kind === "project" && typeof scope.projectId === "string" && scope.projectId) {
      const project = projects.get(scope.projectId);
      if (project.hostId !== scope.hostId) throw new Error("文件工作区与主机不匹配");
      return project.hostId ? hosts.workspaceFiles(project.hostId, project.path) : workspaceFiles(project.path);
    }
    if (scope?.kind === "daily" && typeof scope.sessionId === "string"
      && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(scope.sessionId)) {
      return workspaceFiles(join(daily, scope.sessionId));
    }
    throw new Error("文件工作区无效");
  }
  const searches = new WeakMap<WebContents, AbortController>();
  const completions = new WeakMap<WebContents, AbortController>();
  const watchers = new WeakMap<WebContents, Map<number, () => void>>();

  ipcMain.on(FILE_WATCH_CHANNEL, (event, id: number, scope?: WorkspaceFileScope, path?: string) => {
    assertOwningWindow(event);
    const { sender } = event;
    let subscriptions = watchers.get(sender);
    subscriptions?.get(id)?.();
    subscriptions?.delete(id);
    if (!scope || typeof path !== "string") return;
    if (!subscriptions) {
      const active = new Map<number, () => void>();
      const cleanup = () => {
        sender.off("destroyed", cleanup);
        sender.off("did-start-loading", cleanup);
        for (const stop of active.values()) stop();
        watchers.delete(sender);
      };
      subscriptions = active;
      watchers.set(sender, active);
      sender.once("destroyed", cleanup);
      sender.once("did-start-loading", cleanup);
    }
    try {
      subscriptions.set(id, reader(scope).watchDirectory(path, (change) => {
        if (!sender.isDestroyed()) sender.send(FILE_CHANGE_CHANNEL, id, change);
      }));
    } catch {
      if (!sender.isDestroyed()) sender.send(FILE_CHANGE_CHANNEL, id, { kind: "unavailable" });
    }
  });

  ipcMain.handle(FILE_LIST_CHANNEL, (event, scope: WorkspaceFileScope, path: string) => {
    assertOwningWindow(event);
    return reader(scope).listDirectory(path);
  });
  ipcMain.handle(FILE_PREVIEW_CHANNEL, (event, scope: WorkspaceFileScope, path: string) => {
    assertOwningWindow(event);
    return reader(scope).readPreview(path);
  });
  ipcMain.handle(FILE_DOCUMENT_RANGE_CHANNEL, (event, scope: WorkspaceFileScope, path: string, range: WorkspaceFileRange) => {
    assertOwningWindow(event);
    return reader(scope).readDocumentRange(path, range);
  });
  registerMediaProtocol();
  ipcMain.handle(FILE_MEDIA_OPEN_CHANNEL, (event, scope: WorkspaceFileScope, path: string, preview) => {
    assertOwningWindow(event);
    return openMediaStream(event.sender, preview, (range) => reader(scope).readMediaRange(path, range));
  });
  ipcMain.handle(FILE_GIT_CHANNEL, (event, scope: WorkspaceFileScope) => {
    assertOwningWindow(event);
    return reader(scope).gitStatus();
  });
  ipcMain.handle(FILE_GIT_REVIEW_CHANNEL, async (event, scope: WorkspaceFileScope, request: GitReviewRequest) => {
    assertOwningWindow(event);
    const files = reader(scope);
    return "localPath" in files ? readGitReview(await files.localPath(""), request) : files.gitReview(request);
  });
  ipcMain.handle(FILE_REVEAL_CHANNEL, async (event, scope: WorkspaceFileScope, path: string) => {
    assertOwningWindow(event);
    const files = reader(scope);
    if (!("localPath" in files)) throw new Error("只能定位本地工作区中的文件");
    shell.showItemInFolder(await files.localPath(path));
  });
  ipcMain.handle(FILE_SEARCH_CHANNEL, (event, scope: WorkspaceFileScope, query: string, options?: WorkspaceSearchOptions) => {
    assertOwningWindow(event);
    // Expanded folders are independent. Only a new keyword supersedes the previous search.
    if (options?.pathCompletion && (!query || query.endsWith("/"))) {
      return reader(scope).searchFiles(query, options);
    }
    // A prompt completion and the file panel can be active in the same window.
    const pending = options?.pathCompletion ? completions : searches;
    pending.get(event.sender)?.abort();
    const search = new AbortController();
    pending.set(event.sender, search);
    return reader(scope).searchFiles(query, options, search.signal);
  });
}
