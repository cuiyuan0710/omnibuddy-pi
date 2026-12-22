import { app, autoUpdater, protocol } from "electron";
import { appConfig } from "../../../../app.config.js";
import { runDesktopApp } from "./app-lifecycle.js";

app.setName(appConfig.displayName);
protocol.registerSchemesAsPrivileged([{ scheme: "omnibuddy-media", privileges: { standard: true, secure: true, stream: true } }]);

void runDesktopApp(app, autoUpdater, async (showWindow) => {
  // Only the instance holding the lock should load Pi and register IPC handlers.
  const { initializeDesktop } = await import("./desktop.js");
  return initializeDesktop(showWindow);
}).catch((error: unknown) => {
  console.error("Unable to start desktop application:", error instanceof Error ? error.message : String(error));
  app.quit();
});
