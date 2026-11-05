import { useShellStore, type ThemePreference } from "@/stores/shell-store";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

/** 外观设置页：主题偏好及后续外观选项集中在此处。 */
export function AppearancePanel() {
  const theme = useShellStore((state) => state.theme);
  const setTheme = useShellStore((state) => state.setTheme);

  return (
    <section
      aria-label="外观设置"
      className="min-w-0 flex-1 overflow-y-auto px-4 py-1 sm:px-6 sm:py-1.5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-sm font-medium text-foreground">主题</h3>
          <p className="mt-1 text-xs text-muted-foreground">选择应用的显示主题</p>
        </div>
        <div className="inline-flex w-fit max-w-full items-center gap-1 rounded-xl bg-muted p-1">
          {THEME_OPTIONS.map(({ value, label }) => {
            const selected = theme === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={selected}
                className={`rounded-lg px-3 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                onClick={() => setTheme(value)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
