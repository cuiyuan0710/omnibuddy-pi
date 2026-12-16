import type { App, AutoUpdater, BrowserWindow } from "electron";

export interface DesktopSession {
  createWindow(): BrowserWindow;
  dispose(): Promise<void>;
}

/** A single desktop session owns the main window, including while it is hidden. */
export async function runDesktopApp(
  app: App,
  autoUpdater: AutoUpdater,
  initialize: (showWindow: () => void) => Promise<DesktopSession>,
): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  let session: DesktopSession | undefined;
  let mainWindow: BrowserWindow | undefined;
  let waitingForPaint = false;
  let quitting = false;
  let disposing = false;

  function markQuitting(): void {
    quitting = true;
  }

  function showWindow(): void {
    // Startup always opens the window once initialization has completed.
    if (!session || quitting) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      const window = session.createWindow();
      mainWindow = window;
      waitingForPaint = true;
      window.once("ready-to-show", () => {
        if (mainWindow !== window || !waitingForPaint) return;
        waitingForPaint = false;
        showWindow();
      });
      window.on("close", (event) => {
        if (quitting) return;
        event.preventDefault();
        waitingForPaint = false;
        window.hide();
      });
      window.once("session-end", markQuitting);
      window.once("closed", () => {
        if (mainWindow === window) mainWindow = undefined;
      });
      return;
    }

    if (waitingForPaint) return;
    if (process.platform === "darwin" && app.isHidden()) app.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }

  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  // Even if the native window is destroyed, the tray or a relaunch can recreate it.
  app.on("window-all-closed", () => {});
  // Native updates can start closing windows before Electron emits before-quit.
  autoUpdater.on("before-quit-for-update", markQuitting);
  app.on("before-quit", (event) => {
    markQuitting();
    if (!session) return;
    event.preventDefault();
    if (disposing) return;
    disposing = true;
    void session.dispose().catch((error: unknown) => {
      console.error("Unable to shut down desktop sessions cleanly:", error);
    }).finally(() => {
      session = undefined;
      app.quit();
    });
  });

  await app.whenReady();
  if (quitting) return;
  session = await initialize(showWindow);
  showWindow();
}
