import { ASSISTANT_FONT_SIZES, type ThemePreference } from "@omnibuddy/contracts";
import { Switch } from "@/components/ui/switch";
import { useShellStore } from "@/stores/shell-store";
import { SegmentedSettingRow } from "./segmented-setting-row";
import { SettingRow } from "./setting-row";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

const FONT_SIZE_OPTIONS = ASSISTANT_FONT_SIZES.map((value) => ({ value, label: `${value}px` }));

export function AppearancePanel() {
  const theme = useShellStore((state) => state.theme);
  const setTheme = useShellStore((state) => state.setTheme);
  const assistantFontSize = useShellStore((state) => state.assistantFontSize);
  const setAssistantFontSize = useShellStore((state) => state.setAssistantFontSize);
  const showConversationTabs = useShellStore((state) => state.showConversationTabs);
  const setShowConversationTabs = useShellStore((state) => state.setShowConversationTabs);

  return (
    <section
      aria-label="外观设置"
      className="min-w-0 flex-1 space-y-6 overflow-y-auto px-4 py-1 sm:px-6 sm:py-1.5"
    >
      <SegmentedSettingRow
        title="主题"
        description="选择应用的显示主题"
        options={THEME_OPTIONS}
        value={theme}
        onChange={setTheme}
      />
      <SegmentedSettingRow
        title="文字大小"
        description="调整对话消息和输入框的文字大小"
        options={FONT_SIZE_OPTIONS}
        value={assistantFontSize}
        onChange={setAssistantFontSize}
      />
      <SettingRow title="显示顶部会话标签栏" description="在顶部切换会话，隐藏标签栏会保留已打开的标签页">
        <Switch
          aria-label="显示顶部会话标签栏"
          checked={showConversationTabs}
          onCheckedChange={setShowConversationTabs}
          className="transition-none [&_[data-slot=switch-thumb]]:transition-none"
        />
      </SettingRow>
    </section>
  );
}
