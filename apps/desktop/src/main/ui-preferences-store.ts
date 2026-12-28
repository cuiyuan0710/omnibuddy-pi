import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  DEFAULT_UI_PREFERENCES,
  normalizeUiPreferences,
  type ThemePreference,
  type UiPreferences,
  type UiPreferencesControls,
  type UiPreferencesPatch,
} from "@omnibuddy/contracts";

const FILE_VERSION = 1;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PersistedWindowState {
  bounds: WindowBounds;
  maximized: boolean;
}

interface UiPreferencesFile extends UiPreferences {
  windowBounds: WindowBounds | null;
  windowMaximized: boolean;
}

function normalizeWindowBounds(value: unknown): WindowBounds | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const values = [record.x, record.y, record.width, record.height];
  if (!values.every((item) => typeof item === "number" && Number.isFinite(item))) return null;
  if ((record.width as number) <= 0 || (record.height as number) <= 0) return null;
  return {
    x: Math.round(record.x as number),
    y: Math.round(record.y as number),
    width: Math.round(record.width as number),
    height: Math.round(record.height as number),
  };
}

/** Persists small device-local UI preferences as one atomic JSON document. */
export class UiPreferencesStore implements UiPreferencesControls {
  private queued: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  load(): Promise<UiPreferences> {
    return this.run(async () => {
      const file = await this.read();
      return {
        theme: file.theme,
        assistantFontSize: file.assistantFontSize,
        defaultThinkingLevel: file.defaultThinkingLevel,
        sidebarExpanded: file.sidebarExpanded,
        showConversationTabs: file.showConversationTabs,
        pinnedConversations: file.pinnedConversations,
        conversationTabs: file.conversationTabs,
      };
    });
  }

  loadWindowBounds(): Promise<WindowBounds | null> {
    return this.run(async () => (await this.read()).windowBounds);
  }

  loadDesktopState(): Promise<{ theme: ThemePreference; bounds: WindowBounds | null; maximized: boolean }> {
    return this.run(async () => {
      const file = await this.read();
      return { theme: file.theme, bounds: file.windowBounds, maximized: file.windowMaximized };
    });
  }

  save(patch: UiPreferencesPatch): Promise<void> {
    return this.run(async () => {
      const current = await this.read();
      await this.write({ ...current, ...normalizeUiPreferences({ ...current, ...patch }) });
    });
  }

  saveWindowBounds(bounds: WindowBounds): Promise<void> {
    return this.run(async () => {
      const current = await this.read();
      await this.write({
        ...current,
        windowBounds: normalizeWindowBounds(bounds),
      });
    });
  }

  saveWindowState(state: PersistedWindowState): Promise<void> {
    return this.run(async () => {
      const current = await this.read();
      await this.write({
        ...current,
        windowBounds: normalizeWindowBounds(state.bounds),
        windowMaximized: state.maximized,
      });
    });
  }

  /** Close-time fallback; writes the latest window state without waiting for an async queue. */
  saveWindowStateSync(state: PersistedWindowState): void {
    const current = this.readSync();
    this.writeSync({
      ...current,
      windowBounds: normalizeWindowBounds(state.bounds),
      windowMaximized: state.maximized,
    });
  }

  private async read(): Promise<UiPreferencesFile> {
    let source: string;
    try {
      source = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { ...DEFAULT_UI_PREFERENCES, windowBounds: null, windowMaximized: false };
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(source) as unknown;
      return {
        ...normalizeUiPreferences(parsed),
        windowBounds:
          typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
            ? normalizeWindowBounds((parsed as Record<string, unknown>).windowBounds)
            : null,
        windowMaximized:
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          typeof (parsed as Record<string, unknown>).windowMaximized === "boolean"
            ? (parsed as Record<string, unknown>).windowMaximized as boolean
            : false,
      };
    } catch {
      // A malformed preferences file should not prevent the application from opening.
      return { ...DEFAULT_UI_PREFERENCES, windowBounds: null, windowMaximized: false };
    }
  }

  private readSync(): UiPreferencesFile {
    let source: string;
    try {
      source = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { ...DEFAULT_UI_PREFERENCES, windowBounds: null, windowMaximized: false };
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(source) as unknown;
      const record =
        typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : undefined;
      return {
        ...normalizeUiPreferences(parsed),
        windowBounds: record ? normalizeWindowBounds(record.windowBounds) : null,
        windowMaximized: typeof record?.windowMaximized === "boolean" ? record.windowMaximized : false,
      };
    } catch {
      return { ...DEFAULT_UI_PREFERENCES, windowBounds: null, windowMaximized: false };
    }
  }

  private async write(value: UiPreferencesFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify({ version: FILE_VERSION, ...value }, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600, flag: "wx" },
      );
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private writeSync(value: UiPreferencesFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(
        temporaryPath,
        `${JSON.stringify({ version: FILE_VERSION, ...value }, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600, flag: "wx" },
      );
      renameSync(temporaryPath, this.filePath);
    } catch (error) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // Ignore cleanup errors and preserve the original write failure.
      }
      throw error;
    }
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queued.then(operation);
    this.queued = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
