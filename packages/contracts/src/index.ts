import type { HostPlatform, WindowChrome } from "./window-chrome.js";
import type { ConversationEvent, ConversationRun } from "./conversation.js";
import type { WorkspaceFileControls } from "./files.js";
import { isAgentThinkingLevel, type AgentThinkingLevel } from "./agent.js";
import type {
  AgentModelOption,
  AgentModelSelection,
  AgentModelSettings,
  ContextUsageInfo,
  ModelSettingsCapability,
  AgentResourceSettingsCapability,
  RemoteHostControls,
  RemoteWorkspaceSummary,
} from "./agent.js";

export * from "./agent.js";
export * from "./conversation.js";
export * from "./cloud.js";
export * from "./files.js";

export {
  resolveTrafficLightPosition,
  resolveWindowChrome,
  type WindowChrome,
} from "./window-chrome.js";
export type { HostPlatform } from "./window-chrome.js";
export { windowChromeConfig } from "./window-chrome.config.js";

export type ThemePreference = "system" | "light" | "dark";
export type ThinkingLevelPreference = "auto" | AgentThinkingLevel;

function isThinkingLevelPreference(value: unknown): value is ThinkingLevelPreference {
  return value === "auto" || (typeof value === "string" && isAgentThinkingLevel(value));
}

export const ASSISTANT_FONT_SIZES = [13, 14, 15, 16, 17] as const;
export type AssistantFontSize = (typeof ASSISTANT_FONT_SIZES)[number];

function isAssistantFontSize(value: unknown): value is AssistantFontSize {
  return ASSISTANT_FONT_SIZES.some((size) => size === value);
}

/** Device-local preferences shared by the desktop and browser UI hosts. */
export interface UiPreferences {
  theme: ThemePreference;
  assistantFontSize: AssistantFontSize;
  defaultThinkingLevel: ThinkingLevelPreference;
  sidebarExpanded: boolean;
  pinnedConversations: Record<string, string[]>;
}

export type UiPreferencesPatch = Partial<UiPreferences>;

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  theme: "system",
  assistantFontSize: 14,
  defaultThinkingLevel: "high",
  sidebarExpanded: true,
  pinnedConversations: {},
};

function normalizePinnedConversations(value: unknown): Record<string, string[]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([groupId, ids]) => {
      if (!groupId || !Array.isArray(ids)) return [];
      return [[groupId, [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))]]];
    }),
  );
}

/** Normalize persisted values so old, partial, or malformed settings have safe defaults. */
export function normalizeUiPreferences(value: unknown): UiPreferences {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ...DEFAULT_UI_PREFERENCES };
  }
  const record = value as Record<string, unknown>;
  return {
    theme:
      record.theme === "light" || record.theme === "dark" || record.theme === "system"
        ? record.theme
        : DEFAULT_UI_PREFERENCES.theme,
    assistantFontSize: isAssistantFontSize(record.assistantFontSize)
      ? record.assistantFontSize
      : DEFAULT_UI_PREFERENCES.assistantFontSize,
    defaultThinkingLevel: isThinkingLevelPreference(record.defaultThinkingLevel)
      ? record.defaultThinkingLevel
      : DEFAULT_UI_PREFERENCES.defaultThinkingLevel,
    sidebarExpanded:
      typeof record.sidebarExpanded === "boolean"
        ? record.sidebarExpanded
        : DEFAULT_UI_PREFERENCES.sidebarExpanded,
    pinnedConversations: normalizePinnedConversations(record.pinnedConversations),
  };
}

/** Validate an untrusted host-boundary update before it reaches persistence. */
export function parseUiPreferencesPatch(value: unknown): UiPreferencesPatch {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("UI preferences update must be an object.");
  }
  const record = value as Record<string, unknown>;
  const patch: UiPreferencesPatch = {};
  for (const key of Object.keys(record)) {
    if (key === "theme") {
      if (record.theme !== "system" && record.theme !== "light" && record.theme !== "dark") {
        throw new Error("Invalid theme preference.");
      }
      patch.theme = record.theme;
    } else if (key === "assistantFontSize") {
      if (!isAssistantFontSize(record.assistantFontSize)) {
        throw new Error("Invalid assistant font size.");
      }
      patch.assistantFontSize = record.assistantFontSize;
    } else if (key === "defaultThinkingLevel") {
      if (!isThinkingLevelPreference(record.defaultThinkingLevel)) {
        throw new Error("Invalid default thinking level.");
      }
      patch.defaultThinkingLevel = record.defaultThinkingLevel;
    } else if (key === "sidebarExpanded") {
      if (typeof record.sidebarExpanded !== "boolean") {
        throw new Error("Invalid sidebar preference.");
      }
      patch.sidebarExpanded = record.sidebarExpanded;
    } else if (key === "pinnedConversations") {
      patch.pinnedConversations = normalizePinnedConversations(record.pinnedConversations);
    } else {
      throw new Error(`Unknown UI preference: ${key}`);
    }
  }
  if (Object.keys(patch).length === 0) throw new Error("UI preferences update cannot be empty.");
  return patch;
}

/** Narrow persistence capability; the host chooses JSON or browser-local storage. */
export interface UiPreferencesControls {
  load(): Promise<UiPreferences>;
  save(patch: UiPreferencesPatch): Promise<void>;
}

/** Project bookmarks belong to the selected host. */
export interface WorkspaceProject { id: string; name: string; path: string; hostId?: string }
export interface ProjectControls {
  list(): Promise<WorkspaceProject[]>;
  choose?(): Promise<WorkspaceProject | null>;
  addRemoteWorkspace?(hostId: string, workspace: RemoteWorkspaceSummary): Promise<WorkspaceProject>;
  openWorkspace?(name: string): Promise<WorkspaceProject>;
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

/** Session operations, grouped by the selected working directory. */
export interface ConversationControls {
  list(projectId?: string, hostId?: string, cwd?: string): Promise<ConversationSummary[]>;
  create(projectId?: string, hostId?: string, cwd?: string): Promise<ConversationSummary>;
  remove(sessionId: string, cwd: string, hostId?: string): Promise<void>;
  history(sessionId: string, cwd: string, hostId?: string): Promise<ConversationRun[]>;
  listModels(cwd?: string, hostId?: string): Promise<AgentModelOption[]>;
  getModelSettings(sessionId: string, cwd: string, hostId?: string): Promise<AgentModelSettings | undefined>;
  setModelSettings(sessionId: string, cwd: string, settings: AgentModelSelection, hostId?: string): Promise<void>;
  getContextUsage(sessionId: string, cwd: string, hostId?: string): Promise<ContextUsageInfo | null>;
  startTurn(request: {
    sessionId: string;
    requestId?: string;
    cwd: string;
    prompt: string;
    hostId?: string;
    model?: AgentModelSelection;
  }): Promise<{ runId: string }>;
  abort(runId: string): Promise<void>;
  subscribe(handler: (event: ConversationEvent) => void): () => void;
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
  /** Device-local appearance and shell preferences. */
  preferences: UiPreferencesControls;
  /** Present only in the Electron host on supported auto-update targets. */
  updater?: AppUpdater;
  /** Missing window controls means the host does not render a title bar. */
  windowControls?: WindowControls;
  /** Missing platform means the host is a browser. */
  platform?: HostPlatform;
  environments?: import("./cloud.js").EnvironmentAccess;
  /** Only available while using an official managed environment. */
  cloud?: import("./cloud.js").CloudEnvironmentControls;
  projects?: ProjectControls;
  files?: WorkspaceFileControls;
  conversations?: ConversationControls;
  modelSettings?: ModelSettingsCapability;
  /** Tool settings, Skills, and MCP configuration on local and remote Agent hosts. */
  resourceSettings?: AgentResourceSettingsCapability;
  /** Remote SSH hosts and their Dockerized Pi worker lifecycle. */
  remoteHosts?: RemoteHostControls;
}
