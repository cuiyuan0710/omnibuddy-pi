import { contextBridge, ipcRenderer } from "electron";
import type { AgentEventEnvelope, AppInfo, AppUpdater, AppUpdateState, ConversationControls, HostPlatform, RemoteHostControls, RemoteRuntimeInstallProgressEvent, RemoteWorkspaceSummary, WindowControls, WindowState } from "@omnibuddy/contracts";
import { appConfig } from "../../../../app.config.js";
import {
  APP_INFO_CHANNEL,
  WINDOW_STATE_CHANNEL, WINDOW_STATE_CHANGED_CHANNEL, WINDOW_MINIMIZE_CHANNEL,
  WINDOW_DEVTOOLS_AVAILABLE_CHANNEL, WINDOW_TOGGLE_MAXIMIZE_CHANNEL,
  WINDOW_TOGGLE_DEVTOOLS_CHANNEL, WINDOW_CLOSE_CHANNEL,
  WINDOW_RELOAD_CHANNEL, WINDOW_ZOOM_IN_CHANNEL, WINDOW_ZOOM_OUT_CHANNEL,
  WINDOW_RESET_ZOOM_CHANNEL,
  PROJECT_LIST_CHANNEL, PROJECT_CHOOSE_CHANNEL, PROJECT_ADD_REMOTE_CHANNEL, PROJECT_RENAME_CHANNEL, PROJECT_REMOVE_CHANNEL,
  CONVERSATION_LIST_CHANNEL, CONVERSATION_CREATE_CHANNEL, CONVERSATION_HISTORY_CHANNEL,
  CONVERSATION_START_CHANNEL, CONVERSATION_ABORT_CHANNEL, CONVERSATION_EVENT_CHANNEL,
  REMOTE_HOST_LIST_CHANNEL, REMOTE_HOST_ADD_CHANNEL, REMOTE_HOST_REMOVE_CHANNEL,
  REMOTE_HOST_CONNECT_CHANNEL, REMOTE_HOST_TRUST_KEY_CHANNEL, REMOTE_HOST_DISCONNECT_CHANNEL,
  REMOTE_HOST_LIST_WORKSPACES_CHANNEL, REMOTE_HOST_CREATE_WORKSPACE_CHANNEL,
  REMOTE_HOST_SET_API_KEY_CHANNEL, REMOTE_HOST_PUBLIC_KEY_CHANNEL,
  REMOTE_HOST_INSPECT_CHANNEL, REMOTE_HOST_INSTALL_CHANNEL, REMOTE_HOST_INSTALL_PROGRESS_CHANNEL,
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
};
contextBridge.exposeInMainWorld("omniBuddy", {
  appName: appConfig.displayName,
  /** 同步平台标识，供 UI 首帧决定窗口 chrome 布局，避免异步查询造成跳动。 */
  platform: process.platform as HostPlatform,
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke(APP_INFO_CHANNEL), windowControls,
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
  conversations: {
    list: (projectId?: string, hostId?: string, cwd?: string) => ipcRenderer.invoke(CONVERSATION_LIST_CHANNEL, projectId, hostId, cwd),
    create: (projectId?: string, hostId?: string, cwd?: string) => ipcRenderer.invoke(CONVERSATION_CREATE_CHANNEL, projectId, hostId, cwd),
    history: (sessionId: string, cwd: string, hostId?: string) => ipcRenderer.invoke(CONVERSATION_HISTORY_CHANNEL, sessionId, cwd, hostId),
    startTurn: (request) => ipcRenderer.invoke(CONVERSATION_START_CHANNEL, request),
    abort: (runId) => ipcRenderer.invoke(CONVERSATION_ABORT_CHANNEL, runId),
    subscribe: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, agentEvent: AgentEventEnvelope) => handler(agentEvent);
      ipcRenderer.on(CONVERSATION_EVENT_CHANNEL, listener);
      return () => { ipcRenderer.removeListener(CONVERSATION_EVENT_CHANNEL, listener); };
    },
  } satisfies ConversationControls,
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
    setApiKey: (hostId, provider, apiKey) => ipcRenderer.invoke(REMOTE_HOST_SET_API_KEY_CHANNEL, hostId, provider, apiKey),
  } satisfies RemoteHostControls,
});
