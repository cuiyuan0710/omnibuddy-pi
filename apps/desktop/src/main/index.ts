import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { AppInfo } from "@omnibuddy/contracts";
import { homedir } from "node:os";
import { appConfig } from "../../../../app.config.js";
import { observeWindowState, registerWindowControlHandlers, registerWindowShortcuts } from "./window-controls";
import { resolveWindowChromeOptions } from "./window-chrome";
import { registerProjectHandlers } from "./project-handlers";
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

// Keep the native app name in sync with the configurable display name.
app.setName(appConfig.displayName);

/** 创建隔离的桌面窗口，预加载脚本仅暴露允许的 IPC 方法。 */
function createMainWindow(
  initialBounds: WindowBounds | null,
  initiallyMaximized: boolean,
  saveWindowState: (state: PersistedWindowState) => Promise<void>,
  saveWindowStateSync: (state: PersistedWindowState) => void,
): void {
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
  window.once("ready-to-show", () => window.show());
  void window.loadFile(resolveDesktopAsset("dist", "renderer", "index.html"));
}

void app.whenReady().then(async () => {
  registerAppInfoHandler();
  const directories = resolveAppDirectories(homedir(), app.isPackaged);
  await ensureAppDirectories(directories);
  const uiPreferences = new UiPreferencesStore(join(directories.home, "preferences.json"));
  registerUiPreferencesHandlers(uiPreferences);
  const savedWindowState = await uiPreferences.loadWindowState();
  let lastWindowBounds = sanitizeWindowBounds(savedWindowState.bounds);
  let lastWindowMaximized = savedWindowState.maximized;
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
  registerProjectHandlers(directories.projectFilePath);
  const conversations = registerConversationHandlers(
    directories.dailyCwd,
    directories.piAgentDir,
    directories.resourceAgentDir,
    builtinSkillsDir,
    directories.projectFilePath,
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
    directories.projectFilePath,
    remoteHosts,
    conversations.invalidateResources,
  );
  registerWindowControlHandlers({ allowDevTools: !app.isPackaged });
  registerUpdateHandlers();
  createMainWindow(lastWindowBounds, lastWindowMaximized, saveWindowState, saveWindowStateSync);
  startUpdateChecks();

  let sessionShutdownStarted = false;
  app.on("before-quit", (event) => {
    if (sessionShutdownStarted) return;
    sessionShutdownStarted = true;
    event.preventDefault();
    remoteHosts.dispose();
    void conversations.dispose().catch((error: unknown) => {
      console.error("Unable to shut down Pi sessions cleanly:", error instanceof Error ? error.message : String(error));
    }).finally(() => app.quit());
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow(lastWindowBounds, lastWindowMaximized, saveWindowState, saveWindowStateSync);
    }
  });
}).catch((error: unknown) => {
  console.error("Unable to start desktop application:", error instanceof Error ? error.message : String(error));
  app.quit();
});


app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
