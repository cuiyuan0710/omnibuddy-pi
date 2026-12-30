import { Blocks, Bot, Box, ChartNoAxesCombined, Cloud, Info, Keyboard, Plug, Server, Settings, Settings2 } from "lucide-react";
import type { AgentToolSettings, RemoteHostSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AppearancePanel } from "@/components/app/settings/appearance-panel";
import { GeneralPanel } from "@/components/app/settings/general-panel";
import { ResourceLabel } from "@/components/app/settings/resource-label";
import { ShortcutsPanel } from "@/components/app/settings/shortcuts-panel";
import { useSettingsCache, type SettingsCache } from "@/components/app/settings/use-settings-cache";
import { AppInfoPanel } from "@/features/about/app-info-panel";

const ModelsPanel = lazy(() => import("./settings/models-panel").then(({ ModelsPanel }) => ({ default: ModelsPanel })));
const ResourceSettingsPanel = lazy(() => import("./settings/resources-panel").then(({ ResourceSettingsPanel }) => ({ default: ResourceSettingsPanel })));
const RemoteHostSettingsPanel = lazy(() => import("@/features/agent/remote-host-dialog").then(({ RemoteHostSettingsPanel }) => ({ default: RemoteHostSettingsPanel })));
const loading = <span role="status" className="m-auto text-sm text-muted-foreground">正在加载设置…</span>;

const RESOURCE_PAGES = [
  { type: "tools", icon: Bot },
  { type: "plugins", icon: ChartNoAxesCombined },
  { type: "skills", icon: Blocks },
  { type: "mcp", icon: Plug },
] as const;
export type SettingsEntry = "general" | "models" | "about" | "ssh-hosts" | "cloud";
type SettingsSection = SettingsEntry | "appearance" | "shortcuts" | (typeof RESOURCE_PAGES)[number]["type"];
const EMPTY_HOSTS: RemoteHostSummary[] = [];

interface SettingsDialogProps {
  runtime: UiRuntime;
  aboutLabel: string;
  environmentForm?: ReactNode;
  toolCache: SettingsCache<AgentToolSettings>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSection: SettingsEntry;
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
  return (
    <div className={active ? "flex min-h-0 min-w-0 flex-1" : "hidden"}>
      <Suspense fallback={loading}>{children}</Suspense>
    </div>
  );
}

function SettingsPages({
  runtime, aboutLabel, environmentForm, toolCache, open, initialSection, onModelsChanged, skillProject,
}: Omit<SettingsDialogProps, "onOpenChange">) {
  const [section, onSectionChange] = useState<SettingsSection>(initialSection);
  const navRef = useRef<HTMLElement>(null);
  const [modelTargetKey, setModelTargetKey] = useState("local");
  const [resourceTargetKey, setResourceTargetKey] = useState(() => skillProject?.hostId ? `remote:${skillProject.hostId}` : "local");
  const { entries, load } = useSettingsCache<RemoteHostSummary[]>();
  const hosts = entries.hosts?.value ?? EMPTY_HOSTS;
  const hostsChanged = useRef(false);
  const generalPages = [
    { type: "general", label: "常规", icon: Settings, visible: true },
    { type: "appearance", label: "外观", icon: Settings2, visible: true },
    { type: "shortcuts", label: "快捷键", icon: Keyboard, visible: true },
    { type: "models", label: "模型设置", icon: Box, visible: Boolean(runtime.modelSettings) },
  ] as const;
  const remotePages = [
    { type: "ssh-hosts", label: "SSH 主机", icon: Server, visible: Boolean(runtime.remoteHosts) },
    { type: "cloud", label: "官方云端环境", icon: Cloud, visible: Boolean(environmentForm) },
  ] as const;

  useEffect(() => {
    if (open) navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [open, section]);

  useEffect(() => {
    const controls = runtime.remoteHosts;
    if (!controls) return;
    if (section === "ssh-hosts") {
      hostsChanged.current = true;
      return;
    }
    if (section !== "models" && !RESOURCE_PAGES.some((page) => page.type === section)) return;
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
      <ScrollArea
        className="settings-nav-divider h-full min-h-0 w-44 shrink-0"
        viewportClassName="scroll-py-2"
      >
        <nav ref={navRef} aria-label="设置分类" className="p-2">
          <div role="group" aria-labelledby="settings-general-group">
            <h2
              id="settings-general-group"
              className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
            >
              通用
            </h2>
            {generalPages.map(({ type, label, icon: Icon, visible }) => visible && (
              <button
                key={type}
                type="button"
                aria-current={section === type ? "page" : undefined}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === type ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                onClick={() => onSectionChange(type)}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate" title={label}>{label}</span>
              </button>
            ))}
          </div>

          {runtime.resourceSettings ? (
            <div role="group" aria-labelledby="settings-agent-group" className="mt-3">
              <h2
                id="settings-agent-group"
                className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
              >
                AI 能力
              </h2>
              {RESOURCE_PAGES.map(({ type, icon: Icon }) => (
                <button
                  key={type}
                  type="button"
                  aria-current={section === type ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === type ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                  onClick={() => onSectionChange(type)}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <ResourceLabel type={type} />
                </button>
              ))}
            </div>
          ) : null}

          {remotePages.some((page) => page.visible) ? (
            <div role="group" aria-labelledby="settings-remote-group" className="mt-3">
              <h2
                id="settings-remote-group"
                className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
              >
                远程主机
              </h2>
              {remotePages.map(({ type, label, icon: Icon, visible }) => visible && (
                <button
                  key={type}
                  type="button"
                  aria-current={section === type ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === type ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                  onClick={() => onSectionChange(type)}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div role="group" aria-labelledby="settings-other-group" className="mt-3">
            <h2
              id="settings-other-group"
              className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground"
            >
              其他
            </h2>
            <button
              type="button"
              aria-current={section === "about" ? "page" : undefined}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${section === "about" ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
              onClick={() => onSectionChange("about")}
            >
              <Info aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate" title={aboutLabel}>{aboutLabel}</span>
            </button>
          </div>
        </nav>
      </ScrollArea>

      {section === "general" && <GeneralPanel />}
      {section === "appearance" && <AppearancePanel />}
      {section === "shortcuts" && <ShortcutsPanel runtime={runtime} />}
      {section === "about" && <AppInfoPanel runtime={runtime} />}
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
      {runtime.resourceSettings && RESOURCE_PAGES.map(({ type }) => (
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
      {section === "ssh-hosts" && (
        <Suspense fallback={loading}><RemoteHostSettingsPanel runtime={runtime} open={open} /></Suspense>
      )}
      {section === "cloud" && environmentForm && (
        <section aria-label="官方云端环境" className="min-w-0 flex-1 space-y-6 overflow-y-auto px-4 py-2 sm:px-6">
          <div>
            <h3 className="text-sm font-medium">官方云端环境</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {runtime.cloud
                ? "切换或断开连接后，已提交的任务会在原环境中继续运行。"
                : "输入环境 ID 即可使用云端的项目、对话和模型。返回本机后可继续使用本机和 SSH 主机。"}
            </p>
          </div>
          {environmentForm}
        </section>
      )}
    </div>
  );
}
