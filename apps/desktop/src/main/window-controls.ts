import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  matchesShortcut, shortcutAvailable, shortcutConflicts, shortcutIds, shortcutsFor,
  type HostPlatform, type WindowAction, type WindowShortcut, type WindowState,
} from "@omnibuddy/contracts";

import { readWindowChrome, subscribeWindowChrome } from "./window-chrome.js";
import {
  WINDOW_CLOSE_CHANNEL,
  WINDOW_DEVTOOLS_AVAILABLE_CHANNEL,
  WINDOW_MINIMIZE_CHANNEL,
  WINDOW_RELOAD_CHANNEL,
  WINDOW_RESET_ZOOM_CHANNEL,
  WINDOW_SHORTCUT_CHANNEL,
  WINDOW_STATE_CHANGED_CHANNEL,
  WINDOW_STATE_CHANNEL,
  WINDOW_TOGGLE_MAXIMIZE_CHANNEL,
  WINDOW_TOGGLE_DEVTOOLS_CHANNEL,
  WINDOW_ZOOM_IN_CHANNEL,
  WINDOW_ZOOM_OUT_CHANNEL,
} from "../shared/ipc.js";

function getWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Window controls require the owning window's main frame");
  }
  return window;
}

function getState(window: BrowserWindow): WindowState {
  return { maximized: window.isMaximized(), chrome: readWindowChrome(window) };
}

/** Push a fresh snapshot; zoom and fullscreen also change the chrome metrics. */
function publishState(window: BrowserWindow): void {
  if (!window.webContents.isDestroyed()) {
    window.webContents.send(WINDOW_STATE_CHANGED_CHANNEL, getState(window));
  }
}

/** Zoom stays in Electron; menu clicks and shortcuts share the same 50–300% limits. */
function changeZoom(window: BrowserWindow, direction: -1 | 1): void {
  const minimum = Math.log(0.5) / Math.log(1.2);
  const maximum = Math.log(3) / Math.log(1.2);
  const contents = window.webContents;
  contents.setZoomLevel(Math.max(minimum, Math.min(maximum, contents.getZoomLevel() + direction)));
  publishState(window);
}

const windowActions: Record<WindowAction, (window: BrowserWindow) => void> = {
  reload: (window) => window.webContents.reload(),
  toggleDevTools: (window) => window.webContents.toggleDevTools(),
  zoomIn: (window) => changeZoom(window, 1),
  zoomOut: (window) => changeZoom(window, -1),
  resetZoom: (window) => {
    window.webContents.setZoomLevel(0);
    publishState(window);
  },
  quit: () => app.quit(),
};

/** Resolve the caller's window rather than accepting renderer-supplied window IDs. */
export function registerWindowControlHandlers({ allowDevTools }: { allowDevTools: boolean }): void {
  ipcMain.handle(WINDOW_STATE_CHANNEL, (event) => getState(getWindow(event)));
  ipcMain.handle(WINDOW_DEVTOOLS_AVAILABLE_CHANNEL, () => allowDevTools);
  ipcMain.handle(WINDOW_MINIMIZE_CHANNEL, (event) => getWindow(event).minimize());
  ipcMain.handle(WINDOW_TOGGLE_MAXIMIZE_CHANNEL, (event) => {
    const window = getWindow(event);
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.handle(WINDOW_TOGGLE_DEVTOOLS_CHANNEL, (event) => {
    if (!allowDevTools) return;
    windowActions.toggleDevTools(getWindow(event));
  });
  ipcMain.handle(WINDOW_RELOAD_CHANNEL, (event) => windowActions.reload(getWindow(event)));
  ipcMain.handle(WINDOW_ZOOM_IN_CHANNEL, (event) => windowActions.zoomIn(getWindow(event)));
  ipcMain.handle(WINDOW_ZOOM_OUT_CHANNEL, (event) => windowActions.zoomOut(getWindow(event)));
  ipcMain.handle(WINDOW_RESET_ZOOM_CHANNEL, (event) => windowActions.resetZoom(getWindow(event)));
  ipcMain.handle(WINDOW_CLOSE_CHANNEL, (event) => getWindow(event).close());
}

/** Keep the custom title bar shortcuts available after removing Electron's native menu. */
export function registerWindowShortcuts(window: BrowserWindow, { allowDevTools }: { allowDevTools: boolean }): void {
  const contents = window.webContents;
  const shortcuts = shortcutsFor(process.platform as HostPlatform);
  if (!app.isPackaged) {
    for (const conflict of shortcutConflicts(shortcuts)) console.warn("快捷键冲突", conflict);
  }
  // Workspace availability and focus are checked in the renderer after forwarding.
  const commands = shortcutIds.filter((id): id is WindowAction | WindowShortcut =>
    (shortcuts[id].scope === "window" || !!shortcuts[id].forward)
    && shortcutAvailable(shortcuts[id], { files: true, devTools: allowDevTools })
  );
  const forwarded = (id: WindowAction | WindowShortcut): id is WindowShortcut => !!shortcuts[id].forward;
  const listener = (event: Electron.Event, input: Electron.Input) => {
    if (input.type !== "keyDown") return;
    const action = commands.find((id) => matchesShortcut(shortcuts[id], input));
    if (!action) return;
    event.preventDefault();
    if (input.isAutoRepeat && !shortcuts[action].repeat) return;
    if (forwarded(action)) contents.send(WINDOW_SHORTCUT_CHANNEL, action);
    else windowActions[action](window);
  };

  contents.on("before-input-event", listener);
  window.once("closed", () => contents.removeListener("before-input-event", listener));
}

/** Native maximize/restore, zoom and fullscreen all republish the window snapshot. */
export function observeWindowState(window: BrowserWindow): void {
  const publish = () => publishState(window);
  window.on("maximize", publish);
  window.on("unmaximize", publish);
  const unsubscribeChrome = subscribeWindowChrome(window, publish);
  window.once("closed", () => {
    window.removeListener("maximize", publish);
    window.removeListener("unmaximize", publish);
    unsubscribeChrome();
  });
}
