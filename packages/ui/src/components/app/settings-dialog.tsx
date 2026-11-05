import { Settings2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AppearancePanel } from "@/components/app/settings/appearance-panel";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 设置窗口按分组组织分类；颜色沿用应用主题语义 token。 */
export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => onOpenChange(nextOpen)}>
      <DialogContent
        showCloseButton
        overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
        contentMotion="lifecycle"
        className="corner-squircle flex h-[min(70vh,40rem)] w-[min(800px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
      >
        <DialogHeader className="flex h-11 shrink-0 flex-row items-center justify-between px-4 pr-14">
          <DialogTitle className="text-sm font-semibold">设置</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分类"
            className="settings-nav-divider w-44 shrink-0 overflow-y-auto p-2"
          >
            <div role="group" aria-labelledby="settings-general-group">
              <h2
                id="settings-general-group"
                className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
              >
                通用
              </h2>
              <button
                type="button"
                aria-current="page"
                className="flex w-full items-center gap-2 rounded-lg bg-accent px-3 py-2 text-left text-[13px] font-medium text-accent-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Settings2 aria-hidden="true" className="size-4 shrink-0" />
                <span>外观</span>
              </button>
            </div>
          </nav>

          <AppearancePanel />
        </div>
      </DialogContent>
    </Dialog>
  );
}
