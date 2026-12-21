import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { EnvironmentForm, EnvironmentMenu, EnvironmentPicker, type EnvironmentProps } from "@/components/app/environment-picker";

import { UpdatePrompt } from "@/features/about/update-prompt";
import { AppSidebar, type WorkspaceSection } from "@/components/app/app-sidebar";
import { AppTitleBar } from "@/components/app/app-title-bar";
import { SettingsDialog, type SettingsEntry } from "@/components/app/settings-dialog";
import { useSettingsCache } from "@/components/app/settings/use-settings-cache";
import { AgentWorkspacePanel } from "@/features/agent/agent-workspace-panel";
import { CapabilityCenterPanel } from "@/features/capabilities/capability-center-panel";
import { UiShowcasePanel } from "@/features/showcase/ui-showcase-panel";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "./components/ui/sidebar";
import { TooltipProvider } from "./components/ui/tooltip";
import { useCloudEnvironment } from "@/hooks/use-cloud-environment";
import { ResolvedThemeContext, useTheme } from "@/hooks/use-theme";
import type { AgentToolSettings, ConversationSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { createConversationLists, sameConversation } from "@/stores/conversation-lists";
import { useShellStore } from "@/stores/shell-store";

interface RootProps {
  runtime: UiRuntime;
}

/** 展开宽度 = 一级图标轨道 + 二级面板；收起后只剩轨道（--sidebar-width-icon）。 */
const SIDEBAR_WIDTH_STYLE = {
  "--sidebar-width": "calc(var(--sidebar-width-icon) + 16rem)",
  "--sidebar-width-icon": "3.125rem",
} as CSSProperties;

export function Root({ runtime }: RootProps) {
  const { theme } = useTheme();
  const { host, pendingId, retryId, recentIds, connect, disconnect } = useCloudEnvironment(runtime);
  const selected = useMemo(() => host ? { ...runtime, ...host, remoteHosts: undefined } : runtime, [host, runtime]);
  const environment = runtime.environments && {
    currentId: host?.cloud.environmentId,
    initialId: pendingId ?? retryId,
    recentIds,
    busy: Boolean(pendingId),
    desktop: Boolean(runtime.windowControls),
    onConnect: connect,
    onDisconnect: disconnect,
  };
  return (
    <ResolvedThemeContext value={theme}>
      {selected.conversations || !environment ? (
        <Workspace key={host?.cloud.environmentId ?? "local"} runtime={selected} environment={environment} />
      ) : (
        <EnvironmentPicker><EnvironmentForm {...environment} /></EnvironmentPicker>
      )}
      <Toaster position="bottom-right" theme={theme} />
    </ResolvedThemeContext>
  );
}

/** Remount host-specific lists, model settings and transcripts when the environment changes. */
function Workspace({ runtime, environment }: RootProps & { environment?: EnvironmentProps }) {
  const theme = useContext(ResolvedThemeContext);
  const sidebarExpanded = useShellStore((state) => state.sidebarExpanded);
  const setSidebarExpanded = useShellStore((state) => state.setSidebarExpanded);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>("agent");
  const [selectedProject, setSelectedProject] = useState<WorkspaceProject>();
  const [selectedConversation, setSelectedConversation] = useState<ConversationSummary>();
  const [selectedRemote, setSelectedRemote] = useState<{ hostId: string; cwd: string }>();
  const [modelSettingsRevision, setModelSettingsRevision] = useState(0);
  const [cloudStatus, setCloudStatus] = useState<"连接中" | "已连接" | "重连中">(runtime.cloud ? "连接中" : "已连接");
  const instanceId = useRef<string | undefined>(undefined);
  const reconnecting = useRef(false);
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  const aboutLabel = `关于 ${runtime.appName}`;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const toolCache = useSettingsCache<AgentToolSettings>();
  const [settingsEntry, setSettingsEntry] = useState<SettingsEntry>("general");
  const conversationLists = useMemo(() => createConversationLists(runtime.conversations), [runtime.conversations]);
  useEffect(() => conversationLists.subscribe(), [conversationLists]);
  useEffect(() => () => { toast.dismiss("cloud-stream"); }, [runtime.cloud]);
  useEffect(() => runtime.cloud?.subscribe((change) => {
    if (change.type === "offline") {
      setCloudStatus("重连中");
      if (reconnecting.current) return;
      reconnecting.current = true;
      toast.warning("正在自动重连云端环境", {
        id: "cloud-stream", description: change.reason,
        action: { label: "立即重连", onClick: () => runtime.cloud?.reconnect() },
      });
    } else if (change.type === "sessions" && change.removedId) {
      setSelectedConversation((current) => current?.id === change.removedId ? undefined : current);
    } else if (change.type === "projects" && change.removedId) {
      conversationLists.removeProject(change.removedId);
      if (selectedProject?.id === change.removedId) {
        setSelectedProject(undefined);
        setSelectedConversation(undefined);
      }
    } else if (change.type === "models" && (!change.sessionId || change.sessionId === selectedConversation?.id)) {
      setModelSettingsRevision((value) => value + 1);
    } else if (change.type === "snapshot") {
      const restarted = instanceId.current && instanceId.current !== change.info.instanceId;
      if (restarted) {
        toast.info("云端 Agent 已重启", {
          id: "cloud-stream",
          description: "正在同步会话。中断的任务不会自动重跑，请先核对已有结果。",
        });
      } else if (reconnecting.current) {
        toast.success("云端连接已恢复", { id: "cloud-stream" });
      }
      instanceId.current = change.info.instanceId;
      reconnecting.current = false;
      setCloudStatus("已连接");
      setSnapshotRevision((value) => value + 1);
      conversationLists.reconcile(change.active);
    }
  }), [runtime.cloud, conversationLists, selectedProject?.id, selectedConversation?.id]);

  // 宿主不提供窗口能力（浏览器构建）时整条标题栏不渲染。
  const windowControls = runtime.windowControls;

  function openNewConversation(project?: WorkspaceProject): void {
    setSelectedProject(project);
    setSelectedRemote(project?.hostId ? { hostId: project.hostId, cwd: project.path } : undefined);
    setSelectedConversation(undefined);
    setActiveSection("agent");
  }

  function openSettings(entry: SettingsEntry): void {
    setSettingsEntry(entry);
    setSettingsOpen(true);
  }

  function openSshHostSettings(): void {
    openSettings("ssh-hosts");
  }

  const handleModelsChanged = useCallback(() => setModelSettingsRevision((value) => value + 1), []);

  async function selectProject(project: WorkspaceProject): Promise<boolean> {
    if (project.hostId) {
      if (!runtime.remoteHosts) throw new Error("当前环境不支持 SSH 远程项目");
      const host = await runtime.remoteHosts.connect(project.hostId);
      if (host.hostKeyVerification) {
        openSshHostSettings();
        return true;
      }
      if (host.status !== "connected" || host.runtimeStatus !== "ready") {
        openSshHostSettings();
        return true;
      }
      const group = conversationLists.groups.getState()[project.id];
      if (!group || group.status === "unavailable" || group.status === "error") void conversationLists.load(project);
    }

    openNewConversation(project);
    return true;
  }

  return (
      <div className="flex h-svh w-full flex-col overflow-hidden">
        <TooltipProvider delay={250}>
          <UpdatePrompt updater={runtime.updater} appName={runtime.appName} />
          <SettingsDialog
            runtime={runtime}
            aboutLabel={aboutLabel}
            environmentForm={environment && (
              <EnvironmentForm {...environment} status={cloudStatus} cloud={settingsOpen ? runtime.cloud : undefined} />
            )}
            toolCache={toolCache}
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            initialSection={settingsEntry}
            onModelsChanged={handleModelsChanged}
            skillProject={selectedProject}
          />
          <SidebarProvider
            open={sidebarExpanded}
            onOpenChange={setSidebarExpanded}
            className="min-h-0 flex-1 flex-col"
            style={SIDEBAR_WIDTH_STYLE}
          >
            {windowControls && (
              <AppTitleBar
                controls={windowControls}
                platform={runtime.platform}
                aboutLabel={aboutLabel}
                onOpenAbout={() => openSettings("about")}
              />
            )}
            <div className="flex min-h-0 flex-1 bg-sidebar">
              <AppSidebar
                runtime={runtime}
                environmentMenu={environment && <EnvironmentMenu {...environment} />}
                cloudStatus={cloudStatus}
                activeSection={activeSection}
                settingsOpen={settingsOpen}
                onSectionChange={setActiveSection}
                onOpenSettings={openSettings}
                onNewConversation={() => openNewConversation()}
                selectedConversation={selectedConversation}
                conversationLists={conversationLists}
                onRemoveProject={(project) => {
                  if (selectedProject?.id !== project.id) return;
                  setSelectedProject(undefined);
                  setSelectedRemote(undefined);
                  setSelectedConversation(undefined);
                }}
                onSelectDailyConversation={(conversation) => {
                  setSelectedProject(undefined);
                  setSelectedRemote(undefined);
                  setSelectedConversation(conversation);
                  setActiveSection("agent");
                }}
                onSelectProjectConversation={(conversation, project) => {
                  setSelectedProject(project);
                  setSelectedRemote(project.hostId ? { hostId: project.hostId, cwd: project.path } : undefined);
                  setSelectedConversation(conversation);
                  setActiveSection("agent");
                }}
                onConversationDeleted={(conversation) => {
                  setSelectedConversation((current) => sameConversation(conversation, current) ? undefined : current);
                }}
                onCreateProjectConversation={openNewConversation}
              />
              <SidebarInset className="min-w-0 overflow-hidden rounded-tl-none border-t border-sidebar-header-border">
                {!windowControls && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 md:hidden">
                    <SidebarTrigger />
                    <span className="truncate text-sm font-medium">{runtime.appName}</span>
                    <button type="button" className="text-sm" onClick={() => openSettings("general")}>设置</button>
                  </div>
                )}
                {activeSection === "agent" ? (
                  <AgentWorkspacePanel
                    runtime={runtime}
                    toolCache={toolCache}
                    appName={runtime.appName}
                    projectName={selectedProject?.name}
                    projectId={selectedProject?.hostId ? undefined : selectedProject?.id}
                    selectedConversation={selectedConversation}
                    selectedHostId={selectedRemote?.hostId ?? selectedConversation?.hostId}
                    selectedCwd={selectedRemote?.cwd ?? selectedProject?.path ?? selectedConversation?.cwd}
                    modelSettingsRevision={modelSettingsRevision}
                    cloudOnline={cloudStatus === "已连接"}
                    snapshotRevision={snapshotRevision}
                    onOpenModelSettings={() => openSettings("models")}
                    onSelectProject={selectProject}
                    onChooseRemoteHost={runtime.remoteHosts ? openSshHostSettings : undefined}
                    onConversationCreated={setSelectedConversation}
                    onStartTurn={(conversation, prompt, model, requestId) => conversationLists.startTurn(selectedProject, conversation, prompt, model, requestId)}
                  />
                ) : (
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="mx-auto w-full max-w-4xl">
                      {activeSection === "capabilities" && <CapabilityCenterPanel />}
                      {activeSection === "ui-showcase" && <UiShowcasePanel theme={theme} />}
                    </div>
                  </div>
                )}
              </SidebarInset>
            </div>
          </SidebarProvider>
        </TooltipProvider>
      </div>
  );
}
