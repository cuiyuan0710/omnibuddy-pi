import { ASSISTANT_FONT_SIZES, type ThemePreference } from "@omnibuddy/contracts";
import { useShellStore } from "@/stores/shell-store";
import { SegmentedSettingRow } from "./segmented-setting-row";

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
    </section>
  );
}
