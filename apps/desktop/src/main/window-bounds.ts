import { screen, type BrowserWindow } from "electron";
import type { PersistedWindowState, WindowBounds } from "./ui-preferences-store.js";

export const WINDOW_DEFAULT_WIDTH = 1100;
export const WINDOW_DEFAULT_HEIGHT = 720;
export const WINDOW_MIN_WIDTH = 720;
export const WINDOW_MIN_HEIGHT = 500;

const SAVE_DEBOUNCE_MS = 400;
const MIN_VISIBLE_PIXELS = 80;

function intersectsDisplay(bounds: WindowBounds, area: Electron.Rectangle): boolean {
  return (
    bounds.x < area.x + area.width &&
    bounds.x + bounds.width > area.x &&
    bounds.y < area.y + area.height &&
    bounds.y + bounds.height > area.y
  );
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

/**
 * Keep a previously saved window usable after a monitor is removed or its work area changes.
 * At least a small portion of the title bar remains visible on one current display.
 */
export function sanitizeWindowBounds(bounds: WindowBounds | null): WindowBounds | null {
  if (!bounds) return null;
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return null;

  const displays = screen.getAllDisplays().map((display) => display.workArea);
  const display =
    displays.find((area) => intersectsDisplay(bounds, area)) ??
    screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(Math.round(bounds.width), WINDOW_MIN_WIDTH), display.width);
  const height = Math.min(Math.max(Math.round(bounds.height), WINDOW_MIN_HEIGHT), display.height);
  const x = clamp(
    Math.round(bounds.x),
    display.x - width + MIN_VISIBLE_PIXELS,
    display.x + display.width - MIN_VISIBLE_PIXELS,
  );
  const y = clamp(
    Math.round(bounds.y),
    display.y,
    display.y + display.height - MIN_VISIBLE_PIXELS,
  );

  return { x, y, width, height };
}

/** Persist the normal bounds after the user stops moving or resizing the window. */
export function observeWindowBounds(
  window: BrowserWindow,
  save: (state: PersistedWindowState) => Promise<void>,
  saveSync: (state: PersistedWindowState) => void,
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const persist = (): void => {
    if (closed || window.isDestroyed()) return;
    void save({ bounds: window.getNormalBounds(), maximized: window.isMaximized() }).catch((error: unknown) => {
      console.error("Unable to save window bounds:", error);
    });
  };

  const schedule = (): void => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      persist();
    }, SAVE_DEBOUNCE_MS);
  };

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (closed || window.isDestroyed()) return;
    try {
      saveSync({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
    } catch (error) {
      console.error("Unable to synchronously save window bounds:", error);
    }
  };

  window.on("move", schedule);
  window.on("resize", schedule);
  window.on("maximize", schedule);
  window.on("unmaximize", schedule);
  window.on("close", flush);

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    window.removeListener("move", schedule);
    window.removeListener("resize", schedule);
    window.removeListener("maximize", schedule);
    window.removeListener("unmaximize", schedule);
    window.removeListener("close", flush);
  };
}
