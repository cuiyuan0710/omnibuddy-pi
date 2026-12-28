import { app, BrowserWindow, ipcMain, Menu, nativeTheme, Tray } from "electron";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { shortcutsFor, type AppInfo, type HostPlatform } from "@omnibuddy/contracts";
import { homedir } from "node:os";
import { appConfig } from "../../../../app.config.js";
import { observeWindowState, registerWindowControlHandlers, registerWindowShortcuts } from "./window-controls";
import { resolveWindowChromeOptions } from "./window-chrome";
import { registerProjectHandlers } from "./project-handlers";
import { registerWorkspaceFileHandlers } from "./workspace-file-handlers";
import { openProjectDirectories } from "./project-directories";
import { registerCloudHandlers } from "./cloud-handlers";
import { registerConversationHandlers } from "./conversation-handlers";
import { RemoteHostManager } from "./remote-host-manager";
import { registerRemoteHostHandlers } from "./remote-host-handlers";
import { registerModelSettingsHandlers } from "./model-settings-handlers";
import { registerResourceSettingsHandlers } from "./resource-settings-handlers";
import { registerUiPreferencesHandlers } from "./ui-preferences-handlers";
import { UiPreferencesStore, type PersistedWindowState, type WindowBounds } from "./ui-preferences-store";
import {
  observeWindowBounds,
  sanitizeWindowBounds,
  WINDOW_DEFAULT_HEIGHT,
  WINDOW_DEFAULT_WIDTH,
  WINDOW_MIN_HEIGHT,
  WINDOW_MIN_WIDTH,
} from "./window-bounds";
import { ensureAppDirectories, resolveAppDirectories } from "./app-directories";
import { APP_INFO_CHANNEL } from "../shared/ipc.js";
import { isAppUpdateSupported, registerUpdateHandlers, startUpdateChecks } from "./updater.js";
import type { DesktopSession } from "./app-lifecycle.js";

/** Resolve assets in both the source checkout and a packaged Electron app. */
function resolveDesktopAsset(...segments: string[]): string {
  const candidates = [
    join(app.getAppPath(), ...segments),
    join(process.cwd(), "apps", "desktop", ...segments),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function resolveBuiltinSkillsDirectory(): string {
  const candidates = [
    join(app.getAppPath(), "builtin-skills"),
    join(app.getAppPath(), "..", "..", "packages", "agent-pi", "builtin-skills"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

/** 注册只读的应用信息请求，供渲染进程显示当前桌面宿主。 */
function registerAppInfoHandler(): void {
  ipcMain.handle(APP_INFO_CHANNEL, (): AppInfo => ({
    name: app.getName(),
    version: appConfig.version,
    updateSupported: isAppUpdateSupported(),
    platform: process.platform,
  }));
}

function createTray(showWindow: () => void): void {
  if (process.platform === "darwin") return;

  const icon = process.platform === "win32" ? "tray.ico" : "tray.png";
  let tray: Tray;
  try {
    tray = new Tray(resolveDesktopAsset("dist", "main", icon));
  } catch (error) {
    console.warn("Unable to create system tray icon:", error);
    return;
  }
  app.once("will-quit", () => tray.destroy());
  tray.setToolTip(app.getName());
  const accelerator = shortcutsFor(process.platform as HostPlatform).quit.keys.join("+");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `显示 ${app.getName()}`, click: showWindow },
    { type: "separator" },
    { label: `退出 ${app.getName()}`, accelerator, click: () => app.quit() },
  ]));
  tray.on("click", showWindow);
}

/** 创建隔离的桌面窗口，预加载脚本仅暴露允许的 IPC 方法。 */
function createMainWindow(
  initialBounds: WindowBounds | null,
  initiallyMaximized: boolean,
  saveWindowState: (state: PersistedWindowState) => Promise<void>,
  saveWindowStateSync: (state: PersistedWindowState) => void,
): BrowserWindow {
  // These bounds are the normal/restored bounds. The window stays hidden until
  // the saved maximized state has been applied, so startup does not flash a
  // normal-sized window before maximizing.
  const window = new BrowserWindow({
    ...(initialBounds
      ? initialBounds
      : {
          width: WINDOW_DEFAULT_WIDTH,
          height: WINDOW_DEFAULT_HEIGHT,
        }),
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    show: false,
    ...resolveWindowChromeOptions(),
    webPreferences: {
      preload: resolveDesktopAsset("dist", "preload", "index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });

  window.setMenu(null);
  observeWindowState(window);
  const stopObservingBounds = observeWindowBounds(window, saveWindowState, saveWindowStateSync);
  window.once("closed", stopObservingBounds);
  if (initiallyMaximized) window.maximize();
  registerWindowShortcuts(window, { allowDevTools: !app.isPackaged });
  void window.loadFile(resolveDesktopAsset("dist", "renderer", "index.html"));
  return window;
}

export async function initializeDesktop(showWindow: () => void): Promise<DesktopSession> {
  registerAppInfoHandler();
  const directories = resolveAppDirectories(homedir(), app.isPackaged);
  await ensureAppDirectories(directories);
  const closeCloud = registerCloudHandlers(directories.home);
  const uiPreferences = new UiPreferencesStore(join(directories.home, "preferences.json"));
  registerUiPreferencesHandlers(uiPreferences);
  const desktopState = await uiPreferences.loadDesktopState();
  // Apply the saved appearance before the tray menu or the first window is created.
  nativeTheme.themeSource = desktopState.theme;
  let lastWindowBounds = desktopState.bounds;
  let lastWindowMaximized = desktopState.maximized;
  const saveWindowState = async (state: PersistedWindowState): Promise<void> => {
    lastWindowBounds = state.bounds;
    lastWindowMaximized = state.maximized;
    await uiPreferences.saveWindowState(state);
  };
  const saveWindowStateSync = (state: PersistedWindowState): void => {
    lastWindowBounds = state.bounds;
    lastWindowMaximized = state.maximized;
    uiPreferences.saveWindowStateSync(state);
  };
  const remoteHosts = await RemoteHostManager.create(
    join(directories.home, "remote-hosts.json"),
    join(directories.home, "remote-host-keys"),
  );
  const builtinSkillsDir = resolveBuiltinSkillsDirectory();
  const projects = await openProjectDirectories(directories.home);
  registerProjectHandlers(projects);
  registerWorkspaceFileHandlers(projects, directories.dailyCwd, remoteHosts);
  const conversations = registerConversationHandlers(
    directories.dailyCwd,
    directories.piAgentDir,
    directories.resourceAgentDir,
    builtinSkillsDir,
    projects,
    remoteHosts,
  );
  registerRemoteHostHandlers(remoteHosts);
  registerModelSettingsHandlers(
    directories.piAgentDir,
    remoteHosts,
    conversations.invalidateModelSettings,
  );
  registerResourceSettingsHandlers(
    directories.resourceAgentDir,
    builtinSkillsDir,
    projects,
    remoteHosts,
    conversations.invalidateResources,
  );
  registerWindowControlHandlers({ allowDevTools: !app.isPackaged });
  registerUpdateHandlers();
  createTray(showWindow);
  startUpdateChecks();

  return {
    createWindow: () => createMainWindow(
      sanitizeWindowBounds(lastWindowBounds),
      lastWindowMaximized,
      saveWindowState,
      saveWindowStateSync,
    ),
    async dispose() {
      closeCloud();
      remoteHosts.dispose();
      try {
        await conversations.dispose();
      } finally {
        projects.close();
      }
    },
  };
}
