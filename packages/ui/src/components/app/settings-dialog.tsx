import { Blocks, Bot, Box, Plug, Server, Settings, Settings2 } from "lucide-react";
import type { AgentToolSettings, RemoteHostSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AppearancePanel } from "@/components/app/settings/appearance-panel";
import { GeneralPanel } from "@/components/app/settings/general-panel";
import { ModelsPanel } from "@/components/app/settings/models-panel";
import { ResourceLabel, ResourceSettingsPanel } from "@/components/app/settings/resources-panel";
import { useSettingsCache } from "@/components/app/settings/use-settings-cache";
import { RemoteHostSettingsPanel } from "@/features/agent/remote-host-dialog";

type SettingsSection = "general" | "appearance" | "models" | "tools" | "skills" | "mcp" | "ssh-hosts";
const EMPTY_HOSTS: RemoteHostSummary[] = [];

interface SettingsDialogProps {
  runtime: UiRuntime;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSection: "general" | "ssh-hosts";
  onModelsChanged: () => void;
  skillProject?: WorkspaceProject;
}

/** 设置窗口按分组组织分类；颜色沿用应用主题语义 token。 */
export function SettingsDialog({ onOpenChange, ...props }: SettingsDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
        contentMotion="lifecycle"
        className="corner-squircle [&_button]:rounded-[var(--radius)] flex h-[min(74vh,44rem)] w-[min(880px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
      >
        <DialogHeader className="flex h-11 shrink-0 flex-row items-center justify-between px-4 pr-14">
          <DialogTitle className="text-sm font-semibold">设置</DialogTitle>
        </DialogHeader>

        <SettingsPages {...props} />
      </DialogContent>
    </Dialog>
  );
}

/** Only mount a heavy panel after its first visit. Release it when the dialog closes. */
function SettingsPage({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  if (!visited && !active) return null;
  return <div className={active ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>{children}</div>;
}

function SettingsPages({
  runtime, open, initialSection, onModelsChanged, skillProject,
}: Omit<SettingsDialogProps, "onOpenChange">) {
  const [section, onSectionChange] = useState<SettingsSection>(initialSection);
  const [modelTargetKey, setModelTargetKey] = useState("local");
  const [resourceTargetKey, setResourceTargetKey] = useState(() => skillProject?.hostId ? `remote:${skillProject.hostId}` : "local");
  const { entries, load } = useSettingsCache<RemoteHostSummary[]>();
  const toolCache = useSettingsCache<AgentToolSettings>();
  const hosts = entries.hosts?.value ?? EMPTY_HOSTS;
  const hostsChanged = useRef(false);

  useEffect(() => {
    const controls = runtime.remoteHosts;
    if (!controls) return;
    if (section === "ssh-hosts") {
      hostsChanged.current = true;
      return;
    }
    if (section === "general" || section === "appearance") return;
    void load("hosts", () => controls.list(), hostsChanged.current).catch((reason: unknown) => {
      toast.error("远程主机列表加载失败", { description: String(reason) });
    });
    hostsChanged.current = false;
  }, [section, load, runtime.remoteHosts]);

  useEffect(() => {
    setResourceTargetKey(skillProject?.hostId ? `remote:${skillProject.hostId}` : "local");
  }, [skillProject?.id, skillProject?.hostId]);

  return (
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
            aria-current={section === "general" ? "page" : undefined}
            className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "general" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
            onClick={() => onSectionChange("general")}
          >
            <Settings aria-hidden="true" className="size-4 shrink-0" />
            <span>常规</span>
          </button>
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

        {runtime.resourceSettings ? (
          <div role="group" aria-labelledby="settings-agent-group" className="mt-3">
            <h2
              id="settings-agent-group"
              className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
            >
              AI 能力
            </h2>
            <button
              type="button"
              aria-current={section === "tools" ? "page" : undefined}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "tools" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
              onClick={() => onSectionChange("tools")}
            >
              <Bot aria-hidden="true" className="size-4 shrink-0" />
              <ResourceLabel type="tools" />
            </button>
            <button
              type="button"
              aria-current={section === "skills" ? "page" : undefined}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "skills" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
              onClick={() => onSectionChange("skills")}
            >
              <Blocks aria-hidden="true" className="size-4 shrink-0" />
              <ResourceLabel type="skills" />
            </button>
            <button
              type="button"
              aria-current={section === "mcp" ? "page" : undefined}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "mcp" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
              onClick={() => onSectionChange("mcp")}
            >
              <Plug aria-hidden="true" className="size-4 shrink-0" />
              <ResourceLabel type="mcp" />
            </button>
          </div>
        ) : null}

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

      {section === "general" && <GeneralPanel />}
      {section === "appearance" && <AppearancePanel />}
      {runtime.modelSettings && (
        <SettingsPage active={section === "models"}>
          <ModelsPanel
            runtime={runtime}
            active={section === "models"}
            hosts={hosts}
            targetKey={modelTargetKey}
            onTargetChange={setModelTargetKey}
            onModelsChanged={onModelsChanged}
          />
        </SettingsPage>
      )}
      {runtime.resourceSettings && (["tools", "skills", "mcp"] as const).map((type) => (
        <SettingsPage key={type} active={section === type}>
          <ResourceSettingsPanel
            runtime={runtime}
            resourceType={type}
            toolCache={toolCache}
            active={section === type}
            hosts={hosts}
            hostsLoading={Boolean(runtime.remoteHosts && !entries.hosts)}
            targetKey={resourceTargetKey}
            onTargetChange={setResourceTargetKey}
            project={skillProject}
          />
        </SettingsPage>
      ))}
      {section === "ssh-hosts" && <RemoteHostSettingsPanel runtime={runtime} open={open} />}
    </div>
  );
}
