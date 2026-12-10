import { Box, Server, Settings2 } from "lucide-react";
import type { UiRuntime } from "@omnibuddy/contracts";
import { useState } from "react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AppearancePanel } from "@/components/app/settings/appearance-panel";
import { ModelsPanel } from "@/components/app/settings/models-panel";
import { RemoteHostSettingsPanel } from "@/features/agent/remote-host-dialog";

export type SettingsSection = "appearance" | "models" | "ssh-hosts";

interface SettingsDialogProps {
  runtime: UiRuntime;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onModelsChanged: () => void;
}

/** 设置窗口按分组组织分类；颜色沿用应用主题语义 token。 */
export function SettingsDialog({
  runtime,
  open,
  onOpenChange,
  section,
  onSectionChange,
  onModelsChanged,
}: SettingsDialogProps) {
  const [modelTargetKey, setModelTargetKey] = useState("local");

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => onOpenChange(nextOpen)}>
      <DialogContent
        showCloseButton
        overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
        contentMotion="lifecycle"
        className="corner-squircle [&_button]:rounded-[var(--radius)] flex h-[min(74vh,44rem)] w-[min(880px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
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
                aria-current={section === "appearance" ? "page" : undefined}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "appearance" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                onClick={() => onSectionChange("appearance")}
              >
                <Settings2 aria-hidden="true" className="size-4 shrink-0" />
                <span>外观</span>
              </button>
              {runtime.modelSettings ? (
                <button
                  type="button"
                  aria-current={section === "models" ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "models" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                  onClick={() => onSectionChange("models")}
                >
                  <Box aria-hidden="true" className="size-4 shrink-0" />
                  <span>模型设置</span>
                </button>
              ) : null}
            </div>

            {runtime.remoteHosts ? (
              <div role="group" aria-labelledby="settings-remote-group" className="mt-3">
                <h2
                  id="settings-remote-group"
                  className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
                >
                  远程主机
                </h2>
                <button
                  type="button"
                  aria-current={section === "ssh-hosts" ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "ssh-hosts" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                  onClick={() => onSectionChange("ssh-hosts")}
                >
                  <Server aria-hidden="true" className="size-4 shrink-0" />
                  <span>SSH 主机</span>
                </button>
              </div>
            ) : null}
          </nav>

          {section === "appearance" ? <AppearancePanel /> : section === "models" && runtime.modelSettings ? (
            <ModelsPanel
              runtime={runtime}
              targetKey={modelTargetKey}
              onTargetChange={setModelTargetKey}
              onModelsChanged={onModelsChanged}
            />
          ) : (
            <RemoteHostSettingsPanel
              runtime={runtime}
              open={open}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
