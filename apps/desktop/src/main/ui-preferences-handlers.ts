import { BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from "electron";
import { parseUiPreferencesPatch } from "@omnibuddy/contracts";
import { UI_PREFERENCES_LOAD_CHANNEL, UI_PREFERENCES_SAVE_CHANNEL } from "../shared/ipc.js";
import { UiPreferencesStore } from "./ui-preferences-store.js";

function assertOwningWindow(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("UI preferences requests require the owning window's main frame");
  }
}

/** Expose only the narrow preference operations required by the renderer. */
export function registerUiPreferencesHandlers(store: UiPreferencesStore): void {
  ipcMain.handle(UI_PREFERENCES_LOAD_CHANNEL, (event) => {
    assertOwningWindow(event);
    return store.load();
  });
  ipcMain.handle(UI_PREFERENCES_SAVE_CHANNEL, (event, patch: unknown) => {
    assertOwningWindow(event);
    const preferences = parseUiPreferencesPatch(patch);
    if (preferences.theme !== undefined) nativeTheme.themeSource = preferences.theme;
    return store.save(preferences);
  });
}
