import { create } from "zustand";
import {
  DEFAULT_UI_PREFERENCES,
  normalizeUiPreferences,
  type ThemePreference,
  type UiPreferencesControls,
  type UiPreferencesPatch,
} from "@omnibuddy/contracts";

export type Theme = "light" | "dark";
export type { ThemePreference } from "@omnibuddy/contracts";

interface ShellState {
  theme: ThemePreference;
  sidebarExpanded: boolean;
  pinnedConversations: Record<string, string[]>;
  setTheme: (theme: ThemePreference) => void;
  setSidebarExpanded: (expanded: boolean) => void;
  setPinnedConversations: (groupId: string, conversationIds: string[]) => void;
}

let preferencesControls: UiPreferencesControls | undefined;
let pendingSave = Promise.resolve();

function persist(patch: UiPreferencesPatch): void {
  if (!preferencesControls) return;
  const controls = preferencesControls;
  pendingSave = pendingSave
    .then(() => controls.save(patch))
    .catch((error: unknown) => {
      console.error("Unable to save local UI preferences:", error);
    });
}

/** Load host-persisted preferences before mounting so the first rendered theme is correct. */
export async function initializeShellPreferences(controls: UiPreferencesControls): Promise<void> {
  preferencesControls = controls;
  try {
    const saved = normalizeUiPreferences(await controls.load());
    useShellStore.setState(saved);
  } catch (error) {
    console.error("Unable to load local UI preferences:", error);
    useShellStore.setState(DEFAULT_UI_PREFERENCES);
  }
}

/** 只保存本地界面偏好，不保存宿主会话或连接状态。 */
export const useShellStore = create<ShellState>((set) => ({
  ...DEFAULT_UI_PREFERENCES,
  /** 选择跟随系统或固定的本地界面主题。 */
  setTheme: (theme) => {
    set({ theme });
    persist({ theme });
  },
  /** 更新桌面侧栏展开状态。 */
  setSidebarExpanded: (sidebarExpanded) => {
    set({ sidebarExpanded });
    persist({ sidebarExpanded });
  },
  setPinnedConversations: (groupId, conversationIds) => {
    const pinnedConversations = {
      ...useShellStore.getState().pinnedConversations,
      [groupId]: conversationIds,
    };
    set({ pinnedConversations });
    persist({ pinnedConversations });
  },
}));
