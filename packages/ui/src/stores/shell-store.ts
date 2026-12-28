import { toast } from "sonner";
import { create } from "zustand";
import {
  DEFAULT_UI_PREFERENCES,
  normalizeUiPreferences,
  type AssistantFontSize,
  type ConversationTabsState,
  type ThemePreference,
  type ThinkingLevelPreference,
  type UiPreferences,
  type UiPreferencesControls,
  type UiPreferencesPatch,
} from "@omnibuddy/contracts";

export type Theme = "light" | "dark";
export type { ThemePreference } from "@omnibuddy/contracts";

interface ShellState extends UiPreferences {
  setTheme: (theme: ThemePreference) => void;
  setAssistantFontSize: (size: AssistantFontSize) => void;
  setDefaultThinkingLevel: (level: ThinkingLevelPreference) => void;
  setSidebarExpanded: (expanded: boolean) => void;
  setShowConversationTabs: (visible: boolean) => void;
  setPinnedConversations: (groupId: string, conversationIds: string[]) => void;
  setConversationPinned: (groupId: string, id: string, pinned: boolean) => void;
  setConversationTabs: (scope: string, tabs: ConversationTabsState) => void;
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
      toast.error("界面偏好设置未能保存");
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

/** 只保存本地界面偏好和选中的标识，聊天内容由宿主管理。 */
export const useShellStore = create<ShellState>((set) => ({
  ...DEFAULT_UI_PREFERENCES,
  /** 选择跟随系统或固定的本地界面主题。 */
  setTheme: (theme) => {
    set({ theme });
    persist({ theme });
  },
  setAssistantFontSize: (assistantFontSize) => {
    set({ assistantFontSize });
    persist({ assistantFontSize });
  },
  setDefaultThinkingLevel: (defaultThinkingLevel) => {
    set({ defaultThinkingLevel });
    persist({ defaultThinkingLevel });
  },
  /** 更新桌面侧栏展开状态。 */
  setSidebarExpanded: (sidebarExpanded) => {
    set({ sidebarExpanded });
    persist({ sidebarExpanded });
  },
  setShowConversationTabs: (showConversationTabs) => {
    set({ showConversationTabs });
    persist({ showConversationTabs });
  },
  setPinnedConversations: (groupId, conversationIds) => {
    const pinnedConversations = {
      ...useShellStore.getState().pinnedConversations,
      [groupId]: conversationIds,
    };
    set({ pinnedConversations });
    persist({ pinnedConversations });
  },
  setConversationPinned: (groupId, id, pinned) => {
    const { pinnedConversations, setPinnedConversations } = useShellStore.getState();
    const ids = pinnedConversations[groupId] ?? [];
    if (ids.includes(id) === pinned) return;
    setPinnedConversations(groupId, pinned ? [id, ...ids] : ids.filter((item) => item !== id));
  },
  setConversationTabs: (scope, tabs) => {
    const current = useShellStore.getState().conversationTabs;
    const saved = current[scope];
    if (!saved && !tabs.tabs.length) return;
    if (saved?.activeIndex === tabs.activeIndex && saved.tabs.length === tabs.tabs.length
      && saved.tabs.every((tab, index) => tab.projectId === tabs.tabs[index].projectId && tab.sessionId === tabs.tabs[index].sessionId)) return;
    const conversationTabs = { ...current };
    if (tabs.tabs.length) conversationTabs[scope] = tabs;
    else delete conversationTabs[scope];
    set({ conversationTabs });
    persist({ conversationTabs });
  },
}));
