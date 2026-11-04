import { Settings2 } from "lucide-react";

import { useShellStore, type ThemePreference } from "@/stores/shell-store";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 设置窗口先保留单一的「通用」分类；颜色沿用应用主题语义 token。 */
export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const theme = useShellStore((state) => state.theme);
  const setTheme = useShellStore((state) => state.setTheme);

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => onOpenChange(nextOpen)}>
      <DialogContent
        showCloseButton
        overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
        contentMotion="lifecycle"
        className="corner-squircle flex h-[min(70vh,40rem)] w-[min(720px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
      >
        <DialogHeader className="flex h-11 shrink-0 flex-row items-center justify-between px-5 pr-14">
          <DialogTitle className="text-sm font-semibold">设置</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分类"
            className="settings-nav-divider w-44 shrink-0 overflow-y-auto p-2"
          >
            <button
              type="button"
              aria-current="page"
              className="flex w-full items-center gap-2 rounded-lg bg-accent px-3 py-2 text-left text-[13px] font-medium text-accent-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Settings2 aria-hidden="true" className="size-4 shrink-0" />
              <span>通用</span>
            </button>
          </nav>

          <section
            aria-labelledby="settings-general-heading"
            className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6"
          >
            <div className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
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
        </div>
      </DialogContent>
    </Dialog>
  );
}
