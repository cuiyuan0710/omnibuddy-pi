import type { HostPlatform, WindowChrome } from "./window-chrome.js";
import type { AgentEventEnvelope, RemoteHostControls, RemoteWorkspaceSummary } from "./agent.js";

export * from "./agent.js";

export {
  resolveTrafficLightPosition,
  resolveWindowChrome,
  type WindowChrome,
} from "./window-chrome.js";
export type { HostPlatform } from "./window-chrome.js";
export { windowChromeConfig } from "./window-chrome.config.js";
/** Desktop persists user-selected local and remote workspace bookmarks. */
export interface WorkspaceProject { id: string; name: string; path: string; hostId?: string }
export interface ProjectControls {
  list(): Promise<WorkspaceProject[]>;
  choose(): Promise<WorkspaceProject | null>;
  addRemoteWorkspace(hostId: string, workspace: RemoteWorkspaceSummary): Promise<WorkspaceProject>;
  rename(projectId: string, name: string): Promise<void>;
  remove(projectId: string): Promise<void>;
}

/** Pi session metadata safe to expose to the renderer. */
export interface ConversationSummary {
  id: string;
  cwd: string;
  hostId?: string;
  title: string;
  createdAt: number;
  modifiedAt: number;
}

/** Text shown when a persisted Pi conversation is reopened. */
export interface ConversationMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

/** Local Pi session operations, grouped by the selected working directory. */
export interface ConversationControls {
  list(projectId?: string, hostId?: string, cwd?: string): Promise<ConversationSummary[]>;
  create(projectId?: string, hostId?: string, cwd?: string): Promise<ConversationSummary>;
  history(sessionId: string, cwd: string, hostId?: string): Promise<ConversationMessage[]>;
  startTurn(request: {
    sessionId: string;
    cwd: string;
    prompt: string;
    hostId?: string;
  }): Promise<{ runId: string }>;
  abort(runId: string): Promise<void>;
  subscribe(handler: (event: AgentEventEnvelope) => void): () => void;
}

/** Desktop's BrowserWindow owns this state; UI only keeps a display snapshot. */
export interface WindowState {
  maximized: boolean;
  /** 宿主绘制的窗口控件占位；随缩放与全屏变化，由 Desktop 推送。 */
  chrome: WindowChrome;
}

/** Narrow capabilities for the custom title bar, implemented by Desktop IPC. */
export interface WindowControls {
  getState(): Promise<WindowState>;
  canOpenDevTools(): Promise<boolean>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  toggleDevTools(): Promise<void>;
  reload(): Promise<void>;
  zoomIn(): Promise<void>;
  zoomOut(): Promise<void>;
  resetZoom(): Promise<void>;
  close(): Promise<void>;
  subscribe(handler: (state: WindowState) => void): () => void;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  updateSupported: boolean;
}

export type AppUpdatePhase =
  | "unsupported"
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "not-available"
  | "error";

export interface AppUpdateState {
  phase: AppUpdatePhase;
  currentVersion: string;
  availableVersion?: string;
  percent?: number;
  error?: string;
}

/** Narrow application update controls, implemented only by supported desktop hosts. */
export interface AppUpdater {
  getState(): Promise<AppUpdateState>;
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  subscribe(handler: (state: AppUpdateState) => void): () => void;
}

/** Host operations exposed to the renderer through its host adapter. */
export interface UiRuntime {
  /** Configurable user-visible application name, independent of package IDs. */
  appName: string;
  getAppInfo(): Promise<AppInfo>;
  /** Present only in the Electron host on supported auto-update targets. */
  updater?: AppUpdater;
  /** Missing window controls means the host does not render a title bar. */
  windowControls?: WindowControls;
  /** Missing platform means the host is a browser. */
  platform?: HostPlatform;
  /** Local project-directory operations are available only in Desktop. */
  projects?: ProjectControls;
  /** Local Pi session operations are available only in Desktop. */
  conversations?: ConversationControls;
  /** Remote SSH hosts and their Dockerized Pi worker lifecycle. */
  remoteHosts?: RemoteHostControls;
}
