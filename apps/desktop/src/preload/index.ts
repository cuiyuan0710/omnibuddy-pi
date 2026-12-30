import { contextBridge, ipcRenderer } from "electron";
import type { AttachmentControls, WorkspaceFileChange, WorkspaceFileControls } from "@omnibuddy/contracts";
import { normalizeRecentEnvironmentIds, type CloudConnection, type CloudEvent, type EnvironmentAccess, type WindowShortcut } from "@omnibuddy/contracts";
import { connectCloudHost } from "@omnibuddy/remote";
import type { AgentResourceSettingsCapability, AppInfo, AppUpdater, AppUpdateState, BuiltinModelLimitsPatch, ConversationControls, ConversationEvent, HostPlatform, ModelProviderInput, ModelSettingsCapability, ModelSettingsControls, ModelSettingsTarget, ModelUpstreamModelsInput, RemoteHostControls, RemoteRuntimeInstallProgressEvent, RemoteWorkspaceSummary, UiPreferencesControls, WindowControls, WindowState } from "@omnibuddy/contracts";
import { appConfig } from "../../../../app.config.js";
import {
  APP_INFO_CHANNEL, ATTACHMENT_CHANNEL,
  CLOUD_EVENT_CHANNEL, CLOUD_INFO_CHANNEL, CLOUD_LISTEN_CHANNEL, CLOUD_REQUEST_CHANNEL, CLOUD_USAGE_CHANNEL,
  UI_PREFERENCES_LOAD_CHANNEL, UI_PREFERENCES_SAVE_CHANNEL,
  WINDOW_STATE_CHANNEL, WINDOW_STATE_CHANGED_CHANNEL, WINDOW_SHORTCUT_CHANNEL, WINDOW_MINIMIZE_CHANNEL,
  WINDOW_DEVTOOLS_AVAILABLE_CHANNEL, WINDOW_TOGGLE_MAXIMIZE_CHANNEL,
  WINDOW_TOGGLE_DEVTOOLS_CHANNEL, WINDOW_CLOSE_CHANNEL,
  WINDOW_RELOAD_CHANNEL, WINDOW_ZOOM_IN_CHANNEL, WINDOW_ZOOM_OUT_CHANNEL,
  WINDOW_RESET_ZOOM_CHANNEL,
  PROJECT_LIST_CHANNEL, PROJECT_CHOOSE_CHANNEL, PROJECT_ADD_REMOTE_CHANNEL, PROJECT_RENAME_CHANNEL, PROJECT_REMOVE_CHANNEL,
  FILE_CHANGE_CHANNEL, FILE_GIT_CHANNEL, FILE_GIT_REVIEW_CHANNEL, FILE_LIST_CHANNEL, FILE_DOCUMENT_RANGE_CHANNEL,
  FILE_MEDIA_OPEN_CHANNEL, FILE_MEDIA_CLOSE_CHANNEL, CLOUD_MEDIA_OPEN_CHANNEL,
  FILE_PREVIEW_CHANNEL, FILE_REVEAL_CHANNEL, FILE_SEARCH_CHANNEL, FILE_WATCH_CHANNEL,
  CONVERSATION_LIST_CHANNEL, CONVERSATION_CREATE_CHANNEL, CONVERSATION_FORK_CHANNEL, CONVERSATION_UPDATE_CHANNEL, CONVERSATION_REMOVE_CHANNEL, CONVERSATION_HISTORY_CHANNEL,
  CONVERSATION_CHANGES_CHANNEL, CONVERSATION_PREVIEW_CHANGES_CHANNEL, CONVERSATION_APPLY_CHANGES_CHANNEL,
  CONVERSATION_START_CHANNEL, CONVERSATION_QUEUE_CHANNEL, CONVERSATION_ABORT_CHANNEL, CONVERSATION_EVENT_CHANNEL,
  CONVERSATION_LIST_MODELS_CHANNEL, CONVERSATION_GET_MODEL_SETTINGS_CHANNEL, CONVERSATION_SET_MODEL_SETTINGS_CHANNEL,
  CONVERSATION_GET_CONTEXT_USAGE_CHANNEL, CONVERSATION_COMPACT_CHANNEL,
  REMOTE_HOST_LIST_CHANNEL, REMOTE_HOST_ADD_CHANNEL, REMOTE_HOST_REMOVE_CHANNEL,
  REMOTE_HOST_CONNECT_CHANNEL, REMOTE_HOST_TRUST_KEY_CHANNEL, REMOTE_HOST_DISCONNECT_CHANNEL,
  REMOTE_HOST_LIST_WORKSPACES_CHANNEL, REMOTE_HOST_CREATE_WORKSPACE_CHANNEL,
  REMOTE_HOST_PUBLIC_KEY_CHANNEL,
  REMOTE_HOST_INSPECT_CHANNEL, REMOTE_HOST_INSTALL_CHANNEL, REMOTE_HOST_INSTALL_PROGRESS_CHANNEL,
  MODEL_SETTINGS_LIST_PROVIDERS_CHANNEL, MODEL_SETTINGS_LIST_APIS_CHANNEL,
  MODEL_SETTINGS_LIST_UPSTREAM_MODELS_CHANNEL,
  MODEL_SETTINGS_SET_BUILTIN_MODEL_LIMITS_CHANNEL,
  MODEL_SETTINGS_SET_MODEL_ENABLED_CHANNEL,
  MODEL_SETTINGS_TEST_NETWORK_CHANNEL, MODEL_SETTINGS_TEST_MODEL_CHANNEL,
  MODEL_SETTINGS_REMOVE_CREDENTIAL_CHANNEL, MODEL_SETTINGS_SAVE_PROVIDER_SETTINGS_CHANNEL,
  MODEL_SETTINGS_ADD_CUSTOM_PROVIDER_CHANNEL,
  MODEL_SETTINGS_UPDATE_CUSTOM_PROVIDER_CHANNEL, MODEL_SETTINGS_REMOVE_CUSTOM_PROVIDER_CHANNEL,
  RESOURCE_SETTINGS_READ_TOOLS_CHANNEL, RESOURCE_SETTINGS_SET_AGENT_PREAMBLE_CHANNEL, RESOURCE_SETTINGS_SET_CODEMODE_ENABLED_CHANNEL,
  RESOURCE_SETTINGS_SET_NARRATION_MODE_CHANNEL, RESOURCE_SETTINGS_SET_PLUGIN_ENABLED_CHANNEL,
  RESOURCE_SETTINGS_LIST_SKILLS_CHANNEL, RESOURCE_SETTINGS_SET_SKILL_ENABLED_CHANNEL, RESOURCE_SETTINGS_READ_MCP_CONFIG_CHANNEL,
  RESOURCE_SETTINGS_RELOAD_CHANNEL, RESOURCE_SETTINGS_SAVE_MCP_CONFIG_CHANNEL,
  UPDATE_STATE_CHANNEL, UPDATE_CHECK_CHANNEL, UPDATE_DOWNLOAD_CHANNEL, UPDATE_INSTALL_CHANNEL, UPDATE_STATE_CHANGED_CHANNEL,
} from "../shared/ipc.js";

const windowControls: WindowControls = {
  getState: () => ipcRenderer.invoke(WINDOW_STATE_CHANNEL),
  canOpenDevTools: () => ipcRenderer.invoke(WINDOW_DEVTOOLS_AVAILABLE_CHANNEL),
  minimize: () => ipcRenderer.invoke(WINDOW_MINIMIZE_CHANNEL),
  toggleMaximize: () => ipcRenderer.invoke(WINDOW_TOGGLE_MAXIMIZE_CHANNEL),
  toggleDevTools: () => ipcRenderer.invoke(WINDOW_TOGGLE_DEVTOOLS_CHANNEL),
  reload: () => ipcRenderer.invoke(WINDOW_RELOAD_CHANNEL),
  zoomIn: () => ipcRenderer.invoke(WINDOW_ZOOM_IN_CHANNEL),
  zoomOut: () => ipcRenderer.invoke(WINDOW_ZOOM_OUT_CHANNEL),
  resetZoom: () => ipcRenderer.invoke(WINDOW_RESET_ZOOM_CHANNEL),
  close: () => ipcRenderer.invoke(WINDOW_CLOSE_CHANNEL),
  subscribe: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, state: WindowState) => handler(state);
    ipcRenderer.on(WINDOW_STATE_CHANGED_CHANNEL, listener);
    return () => { ipcRenderer.removeListener(WINDOW_STATE_CHANGED_CHANNEL, listener); };
  },
  subscribeShortcut: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, action: WindowShortcut) => handler(action);
    ipcRenderer.on(WINDOW_SHORTCUT_CHANNEL, listener);
    return () => { ipcRenderer.removeListener(WINDOW_SHORTCUT_CHANNEL, listener); };
  },
};
const modelSettings: ModelSettingsCapability = {
  forTarget: (target: ModelSettingsTarget): ModelSettingsControls => ({
    listProviders: () => ipcRenderer.invoke(MODEL_SETTINGS_LIST_PROVIDERS_CHANNEL, target),
    listApis: () => ipcRenderer.invoke(MODEL_SETTINGS_LIST_APIS_CHANNEL, target),
    listUpstreamModels: (input: ModelUpstreamModelsInput) => ipcRenderer.invoke(MODEL_SETTINGS_LIST_UPSTREAM_MODELS_CHANNEL, target, input),
    setBuiltinModelLimits: (providerId: string, modelId: string, limits: BuiltinModelLimitsPatch) => ipcRenderer.invoke(MODEL_SETTINGS_SET_BUILTIN_MODEL_LIMITS_CHANNEL, target, providerId, modelId, limits),
    setModelEnabled: (providerId: string, modelId: string, enabled: boolean) => ipcRenderer.invoke(MODEL_SETTINGS_SET_MODEL_ENABLED_CHANNEL, target, providerId, modelId, enabled),
    testNetwork: (providerId) => ipcRenderer.invoke(MODEL_SETTINGS_TEST_NETWORK_CHANNEL, target, providerId),
    testModel: (providerId, modelId) => ipcRenderer.invoke(MODEL_SETTINGS_TEST_MODEL_CHANNEL, target, providerId, modelId),
    removeCredential: (providerId) => ipcRenderer.invoke(MODEL_SETTINGS_REMOVE_CREDENTIAL_CHANNEL, target, providerId),
    saveProviderSettings: (providerId, baseUrl, apiKey) => ipcRenderer.invoke(MODEL_SETTINGS_SAVE_PROVIDER_SETTINGS_CHANNEL, target, providerId, baseUrl, apiKey),
    addCustomProvider: (input: ModelProviderInput) => ipcRenderer.invoke(MODEL_SETTINGS_ADD_CUSTOM_PROVIDER_CHANNEL, target, input),
    updateCustomProvider: (input: ModelProviderInput) => ipcRenderer.invoke(MODEL_SETTINGS_UPDATE_CUSTOM_PROVIDER_CHANNEL, target, input),
    removeCustomProvider: (providerId) => ipcRenderer.invoke(MODEL_SETTINGS_REMOVE_CUSTOM_PROVIDER_CHANNEL, target, providerId),
  }),
};
const resourceSettings: AgentResourceSettingsCapability = {
  forTarget: (target: ModelSettingsTarget) => ({
    readToolSettings: () => ipcRenderer.invoke(RESOURCE_SETTINGS_READ_TOOLS_CHANNEL, target),
    setAgentPreamble: (preamble) => ipcRenderer.invoke(RESOURCE_SETTINGS_SET_AGENT_PREAMBLE_CHANNEL, target, preamble),
    setNarrationMode: (mode) => ipcRenderer.invoke(RESOURCE_SETTINGS_SET_NARRATION_MODE_CHANNEL, target, mode),
    setCodemodeEnabled: (enabled) => ipcRenderer.invoke(RESOURCE_SETTINGS_SET_CODEMODE_ENABLED_CHANNEL, target, enabled),
    setPluginEnabled: (pluginId, enabled) => ipcRenderer.invoke(RESOURCE_SETTINGS_SET_PLUGIN_ENABLED_CHANNEL, target, pluginId, enabled),
    listSkills: (projectId?: string) => ipcRenderer.invoke(RESOURCE_SETTINGS_LIST_SKILLS_CHANNEL, target, projectId),
    setSkillEnabled: (skillId: string, enabled: boolean, projectId?: string) => ipcRenderer.invoke(RESOURCE_SETTINGS_SET_SKILL_ENABLED_CHANNEL, target, skillId, enabled, projectId),
    readMcpConfig: () => ipcRenderer.invoke(RESOURCE_SETTINGS_READ_MCP_CONFIG_CHANNEL, target),
    saveMcpConfig: (text) => ipcRenderer.invoke(RESOURCE_SETTINGS_SAVE_MCP_CONFIG_CHANNEL, target, text),
    reloadResources: () => ipcRenderer.invoke(RESOURCE_SETTINGS_RELOAD_CHANNEL, target),
  }),
};

// Only the shortcuts survive an app restart. The active environment belongs to this window.
const environmentKey = "omnibuddy.cloud-environment";
const recentEnvironmentsKey = "omnibuddy.recent-cloud-environments";
let sessionEnvironmentId: string | undefined;
try { sessionEnvironmentId = sessionStorage.getItem(environmentKey) ?? undefined; } catch { /* Storage is optional. */ }

function loadRecentEnvironmentIds(): string[] {
  try {
    return normalizeRecentEnvironmentIds(JSON.parse(localStorage.getItem(recentEnvironmentsKey) ?? "[]"));
  } catch {
    return [];
  }
}

function mediaOpener(environmentId?: string): NonNullable<WorkspaceFileControls["openMedia"]> {
  return async (scope, path, { version, mime, size }) => {
    const channel = environmentId ? CLOUD_MEDIA_OPEN_CHANNEL : FILE_MEDIA_OPEN_CHANNEL;
    const url = await ipcRenderer.invoke(channel, scope, path, { version, mime, size }, environmentId);
    return { url, release: () => ipcRenderer.send(FILE_MEDIA_CLOSE_CHANNEL, url) };
  };
}

const environments: EnvironmentAccess = {
  initialId: sessionEnvironmentId,
  recentIds: loadRecentEnvironmentIds(),
  saveRecentIds(ids) {
    localStorage.setItem(recentEnvironmentsKey, JSON.stringify(normalizeRecentEnvironmentIds(ids)));
  },
  async connect(id) {
    const connection: CloudConnection = {
      info: () => ipcRenderer.invoke(CLOUD_INFO_CHANNEL, id),
      getUsage: () => ipcRenderer.invoke(CLOUD_USAGE_CHANNEL, id),
      request: (group, method, args) => ipcRenderer.invoke(CLOUD_REQUEST_CHANNEL, id, group, method, args),
      subscribe(handler) {
        const listener = (_event: Electron.IpcRendererEvent, source: string, message: CloudEvent) => {
          if (source === id) handler(message);
        };
        ipcRenderer.on(CLOUD_EVENT_CHANNEL, listener);
        ipcRenderer.send(CLOUD_LISTEN_CHANNEL, id, true);
        return () => {
          ipcRenderer.removeListener(CLOUD_EVENT_CHANNEL, listener);
          ipcRenderer.send(CLOUD_LISTEN_CHANNEL, id, false);
        };
      },
    };
    const host = await connectCloudHost(id, connection);
    host.files.openMedia = mediaOpener(id);
    try { sessionStorage.setItem(environmentKey, id); } catch { /* Storage is optional. */ }
    return host;
  },
  forget() {
    try { sessionStorage.removeItem(environmentKey); } catch { /* Storage is optional. */ }
  },
};

let nextFileWatchId = 0;
const fileListeners = new Map<number, (change: WorkspaceFileChange) => void>();
ipcRenderer.on(FILE_CHANGE_CHANNEL, (_event, id: number, change: WorkspaceFileChange) => {
  fileListeners.get(id)?.(change);
});

contextBridge.exposeInMainWorld("omniBuddy", {
  environments,
  appName: appConfig.displayName,
  /** 同步平台标识，供 UI 首帧决定窗口 chrome 布局，避免异步查询造成跳动。 */
  platform: process.platform as HostPlatform,
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke(APP_INFO_CHANNEL), windowControls,
  preferences: {
    load: () => ipcRenderer.invoke(UI_PREFERENCES_LOAD_CHANNEL),
    save: (patch) => ipcRenderer.invoke(UI_PREFERENCES_SAVE_CHANNEL, patch),
  } satisfies UiPreferencesControls,
  updater: {
    getState: () => ipcRenderer.invoke(UPDATE_STATE_CHANNEL),
    checkForUpdates: () => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
    downloadUpdate: () => ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
    installUpdate: () => ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL),
    subscribe: (handler: (state: AppUpdateState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => handler(state);
      ipcRenderer.on(UPDATE_STATE_CHANGED_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(UPDATE_STATE_CHANGED_CHANNEL, listener); };
    },
  } satisfies AppUpdater,
  projects: {
    list: () => ipcRenderer.invoke(PROJECT_LIST_CHANNEL),
    choose: () => ipcRenderer.invoke(PROJECT_CHOOSE_CHANNEL),
    addRemoteWorkspace: (hostId: string, workspace: RemoteWorkspaceSummary) => ipcRenderer.invoke(PROJECT_ADD_REMOTE_CHANNEL, hostId, workspace),
    rename: (id: string, name: string) => ipcRenderer.invoke(PROJECT_RENAME_CHANNEL, id, name),
    remove: (id: string) => ipcRenderer.invoke(PROJECT_REMOVE_CHANNEL, id),
  },
  files: {
    listDirectory: (scope, path) => ipcRenderer.invoke(FILE_LIST_CHANNEL, scope, path),
    readPreview: (scope, path) => ipcRenderer.invoke(FILE_PREVIEW_CHANNEL, scope, path),
    readDocumentRange: (scope, path, range) => ipcRenderer.invoke(FILE_DOCUMENT_RANGE_CHANNEL, scope, path, range),
    openMedia: mediaOpener(),
    searchFiles: (scope, query, options) => ipcRenderer.invoke(FILE_SEARCH_CHANNEL, scope, query, options),
    gitStatus: (scope) => ipcRenderer.invoke(FILE_GIT_CHANNEL, scope),
    gitReview: (scope, request) => ipcRenderer.invoke(FILE_GIT_REVIEW_CHANNEL, scope, request),
    revealInFolder: (scope, path) => ipcRenderer.invoke(FILE_REVEAL_CHANNEL, scope, path),
    watchDirectory(scope, path, onChange) {
      const id = ++nextFileWatchId;
      fileListeners.set(id, onChange);
      ipcRenderer.send(FILE_WATCH_CHANNEL, id, scope, path);
      return () => {
        fileListeners.delete(id);
        ipcRenderer.send(FILE_WATCH_CHANNEL, id);
      };
    },
  } satisfies WorkspaceFileControls,
  attachments: {
    reserve: (session, hostId) => ipcRenderer.invoke(ATTACHMENT_CHANNEL, "reserve", session, hostId),
    begin: (input, hostId) => ipcRenderer.invoke(ATTACHMENT_CHANNEL, "begin", input, hostId),
    write: (input, hostId) => ipcRenderer.invoke(ATTACHMENT_CHANNEL, "write", input, hostId),
    discard: (input, hostId) => ipcRenderer.invoke(ATTACHMENT_CHANNEL, "discard", input, hostId),
    touch: (input, hostId) => ipcRenderer.invoke(ATTACHMENT_CHANNEL, "touch", input, hostId),
    read: (input, hostId) => ipcRenderer.invoke(ATTACHMENT_CHANNEL, "read", input, hostId),
  } satisfies AttachmentControls,
  conversations: {
    list: (projectId?: string, hostId?: string, cwd?: string) => ipcRenderer.invoke(CONVERSATION_LIST_CHANNEL, projectId, hostId, cwd),
    create: (projectId, hostId, cwd, reservation) => ipcRenderer.invoke(CONVERSATION_CREATE_CHANNEL, projectId, hostId, cwd, reservation),
    fork: (sessionId, cwd, point, hostId) => ipcRenderer.invoke(CONVERSATION_FORK_CHANNEL, sessionId, cwd, point, hostId),
    update: (sessionId, cwd, changes, hostId) => ipcRenderer.invoke(CONVERSATION_UPDATE_CHANNEL, sessionId, cwd, changes, hostId),
    remove: (sessionId: string, cwd: string, hostId?: string) => ipcRenderer.invoke(CONVERSATION_REMOVE_CHANNEL, sessionId, cwd, hostId),
    history: (sessionId: string, cwd: string, hostId?: string) => ipcRenderer.invoke(CONVERSATION_HISTORY_CHANNEL, sessionId, cwd, hostId),
    readChanges: (id, cwd, runId, toolId, hostId) => ipcRenderer.invoke(CONVERSATION_CHANGES_CHANNEL, id, cwd, runId, toolId, hostId),
    previewChanges: (id, cwd, runId, action, hostId) => ipcRenderer.invoke(CONVERSATION_PREVIEW_CHANGES_CHANNEL, id, cwd, runId, action, hostId),
    applyChanges: (id, cwd, runId, action, hostId) => ipcRenderer.invoke(CONVERSATION_APPLY_CHANGES_CHANNEL, id, cwd, runId, action, hostId),
    listModels: (cwd, hostId) => ipcRenderer.invoke(CONVERSATION_LIST_MODELS_CHANNEL, cwd, hostId),
    getModelSettings: (sessionId, cwd, hostId) => ipcRenderer.invoke(CONVERSATION_GET_MODEL_SETTINGS_CHANNEL, sessionId, cwd, hostId),
    setModelSettings: (sessionId, cwd, settings, hostId) => ipcRenderer.invoke(CONVERSATION_SET_MODEL_SETTINGS_CHANNEL, sessionId, cwd, settings, hostId),
    getContextUsage: (sessionId, cwd, hostId) => ipcRenderer.invoke(CONVERSATION_GET_CONTEXT_USAGE_CHANNEL, sessionId, cwd, hostId),
    compact: (sessionId, cwd, instructions, hostId) => ipcRenderer.invoke(CONVERSATION_COMPACT_CHANNEL, sessionId, cwd, instructions, hostId),
    startTurn: (request) => ipcRenderer.invoke(CONVERSATION_START_CHANNEL, request),
    updateQueue: (runId, action) => ipcRenderer.invoke(CONVERSATION_QUEUE_CHANNEL, runId, action),
    abort: (runId) => ipcRenderer.invoke(CONVERSATION_ABORT_CHANNEL, runId),
    subscribe: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, agentEvent: ConversationEvent) => handler(agentEvent);
      ipcRenderer.on(CONVERSATION_EVENT_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(CONVERSATION_EVENT_CHANNEL, listener); };
    },
  } satisfies ConversationControls,
  modelSettings,
  resourceSettings,
  remoteHosts: {
    list: () => ipcRenderer.invoke(REMOTE_HOST_LIST_CHANNEL),
    add: (input) => ipcRenderer.invoke(REMOTE_HOST_ADD_CHANNEL, input),
    publicKey: (hostId) => ipcRenderer.invoke(REMOTE_HOST_PUBLIC_KEY_CHANNEL, hostId),
    remove: (hostId) => ipcRenderer.invoke(REMOTE_HOST_REMOVE_CHANNEL, hostId),
    connect: (hostId) => ipcRenderer.invoke(REMOTE_HOST_CONNECT_CHANNEL, hostId),
    trustHostKey: (hostId, fingerprint) => ipcRenderer.invoke(REMOTE_HOST_TRUST_KEY_CHANNEL, hostId, fingerprint),
    inspect: (hostId) => ipcRenderer.invoke(REMOTE_HOST_INSPECT_CHANNEL, hostId),
    installOrUpgrade: (hostId) => ipcRenderer.invoke(REMOTE_HOST_INSTALL_CHANNEL, hostId),
    subscribeInstallProgress: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, progressEvent: RemoteRuntimeInstallProgressEvent) => handler(progressEvent);
      ipcRenderer.on(REMOTE_HOST_INSTALL_PROGRESS_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(REMOTE_HOST_INSTALL_PROGRESS_CHANNEL, listener); };
    },
    disconnect: (hostId) => ipcRenderer.invoke(REMOTE_HOST_DISCONNECT_CHANNEL, hostId),
    listWorkspaces: (hostId) => ipcRenderer.invoke(REMOTE_HOST_LIST_WORKSPACES_CHANNEL, hostId),
    createWorkspace: (hostId, name) => ipcRenderer.invoke(REMOTE_HOST_CREATE_WORKSPACE_CHANNEL, hostId, name),
  } satisfies RemoteHostControls,
});
