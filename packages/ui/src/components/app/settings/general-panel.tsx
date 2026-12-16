import { AGENT_THINKING_LEVELS, agentThinkingLevelLabel, type ThinkingLevelPreference } from "@omnibuddy/contracts";
import { useShellStore } from "@/stores/shell-store";
import { SegmentedSettingRow } from "./segmented-setting-row";

const THINKING_OPTIONS: { value: ThinkingLevelPreference; label: string }[] = [
  { value: "auto", label: "自动" },
  ...AGENT_THINKING_LEVELS.map((value) => ({ value, label: agentThinkingLevelLabel(value) })),
];

export function GeneralPanel() {
  const defaultThinkingLevel = useShellStore((state) => state.defaultThinkingLevel);
  const setDefaultThinkingLevel = useShellStore((state) => state.setDefaultThinkingLevel);

  return (
    <section
      aria-label="常规设置"
      className="min-w-0 flex-1 space-y-6 overflow-y-auto px-4 py-1 sm:px-6 sm:py-1.5"
    >
      <SegmentedSettingRow
        title="默认思考强度"
        description="用于新对话，按模型支持的档位调整"
        options={THINKING_OPTIONS}
        value={defaultThinkingLevel}
        onChange={setDefaultThinkingLevel}
      />
    </section>
  );
}
