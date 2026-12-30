import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { EnvironmentForm, EnvironmentMenu, EnvironmentPicker, type EnvironmentProps } from "@/components/app/environment-picker";

import { UpdatePrompt } from "@/features/about/update-prompt";
import { AppSidebar, type WorkspaceSection } from "@/components/app/app-sidebar";
import { AppTitleBar } from "@/components/app/app-title-bar";
import { ConversationTabs } from "@/components/app/conversation-tabs";
import type { SettingsEntry } from "@/components/app/settings-dialog";
import { useSettingsCache } from "@/components/app/settings/use-settings-cache";
import { AgentWorkspacePanel } from "@/features/agent/agent-workspace-panel";
import { CapabilityCenterPanel } from "@/features/capabilities/capability-center-panel";
import { Button } from "@/components/ui/button";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "./components/ui/sidebar";
import { TooltipProvider } from "./components/ui/tooltip";
import { useAttachmentTransfer, type AttachmentTransfer } from "@/hooks/use-attachment-transfer";
import { useCloudEnvironment } from "@/hooks/use-cloud-environment";
import { useConversationTabs } from "@/hooks/use-conversation-tabs";
import { ShortcutProvider } from "@/hooks/use-shortcut";
import { ResolvedThemeContext, useTheme } from "@/hooks/use-theme";
import { cn } from "@/lib/utils";
import type { AgentToolSettings, ConversationForkPoint, ConversationSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { connectRemoteHost, createConversationLists } from "@/stores/conversation-lists";
import { useShellStore } from "@/stores/shell-store";

const SettingsDialog = lazy(() => import("@/components/app/settings-dialog").then(({ SettingsDialog }) => ({ default: SettingsDialog })));
const UiShowcasePanel = lazy(() => import("@/features/showcase/ui-showcase-panel").then(({ UiShowcasePanel }) => ({ default: UiShowcasePanel })));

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
  const transfer = useRef<AttachmentTransfer | null>(null);
  const selected = useMemo(() => host ? { ...runtime, ...host, remoteHosts: undefined, files: host.files } : runtime, [host, runtime]);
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
        <ShortcutProvider runtime={selected}>
          <Workspace key={host?.cloud.environmentId ?? "local"} runtime={selected} environment={environment} transfer={transfer} />
        </ShortcutProvider>
      ) : (
        <EnvironmentPicker><EnvironmentForm {...environment} /></EnvironmentPicker>
      )}
      <Toaster position="bottom-right" theme={theme} />
    </ResolvedThemeContext>
  );
}

/** Remount host-specific lists, model settings and transcripts when the environment changes. */
function Workspace({ runtime, environment: access, transfer }: RootProps & { environment?: EnvironmentProps; transfer: RefObject<AttachmentTransfer | null> }) {
  const theme = useContext(ResolvedThemeContext);
  const sidebarExpanded = useShellStore((state) => state.sidebarExpanded);
  const setSidebarExpanded = useShellStore((state) => state.setSidebarExpanded);
  const showConversationTabs = useShellStore((state) => state.showConversationTabs);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>("agent");
  // 桌面端的窗口按钮和拖动区域始终需要标题栏。
  const titleBarVisible = Boolean(runtime.windowControls) || showConversationTabs;
  const tabsVisible = showConversationTabs && activeSection === "agent";
  const [modelSettingsRevision, setModelSettingsRevision] = useState(0);
  const [cloudStatus, setCloudStatus] = useState<"连接中" | "已连接" | "重连中">(runtime.cloud ? "连接中" : "已连接");
  const instanceId = useRef<string | undefined>(undefined);
  const reconnecting = useRef(false);
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  const aboutLabel = `关于 ${runtime.appName}`;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const toolCache = useSettingsCache<AgentToolSettings>();
  // Keep the dialog mounted after the first open so it can restore focus on close.
  const [settingsEntry, setSettingsEntry] = useState<SettingsEntry>();
  const conversationLists = useMemo(() => createConversationLists(runtime), [runtime]);
  useEffect(() => conversationLists.subscribe(), [conversationLists]);
  const tabs = useConversationTabs(runtime, conversationLists, access?.busy);
  const { selectProject: applyProject, environment, dialog } = useAttachmentTransfer(runtime, tabs, access, transfer, cloudStatus === "已连接");
  const { active, closeSession, closeProject } = tabs;
  const { project: selectedProject, conversation: selectedConversation, restoring } = active;
  const forkConversation = useCallback(async (source: ConversationSummary, point: ConversationForkPoint) => {
    const conversation = await conversationLists.fork(selectedProject, source, point);
    tabs.open(selectedProject, conversation);
  }, [conversationLists, selectedProject, tabs.open]);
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
      closeSession(change.removedId, change.projectId);
    } else if (change.type === "projects" && change.removedId) {
      conversationLists.removeProject(change.removedId);
      closeProject(change.removedId);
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
  }), [runtime.cloud, conversationLists, selectedConversation?.id, closeSession, closeProject]);

  function openConversation(project?: WorkspaceProject, conversation?: ConversationSummary): void {
    tabs.open(project, conversation);
    setActiveSection("agent");
  }

  function openNewConversation(): void {
    openConversation();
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
      if (!(await connectRemoteHost(runtime.remoteHosts, project.hostId))) {
        openSshHostSettings();
        return true;
      }
      const group = conversationLists.groups.getState()[project.id];
      if (!group || group.status === "unavailable" || group.status === "error") void conversationLists.load(project);
    }

    applyProject(project);
    return true;
  }

  return (
      <div className="flex h-svh w-full flex-col overflow-hidden">
        <TooltipProvider delay={250}>
          {dialog}
          <UpdatePrompt updater={runtime.updater} appName={runtime.appName} />
          {settingsEntry && (
            <Suspense fallback={null}>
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
            </Suspense>
          )}
          <SidebarProvider
            open={sidebarExpanded}
            onOpenChange={setSidebarExpanded}
            className="min-h-0 flex-1 flex-col"
            style={SIDEBAR_WIDTH_STYLE}
          >
            {titleBarVisible ? (
              <AppTitleBar
                controls={runtime.windowControls}
                platform={runtime.platform}
                aboutLabel={aboutLabel}
                onOpenAbout={() => openSettings("about")}
                onOpenSettings={() => openSettings("general")}
              >
                {tabsVisible && (
                  <ConversationTabs
                    lists={conversationLists}
                    tabs={tabs.tabs}
                    activeId={active.id}
                    onSelect={tabs.activate}
                    onMove={tabs.move}
                    onClose={tabs.close}
                    onNewConversation={openNewConversation}
                  />
                )}
              </AppTitleBar>
            ) : (
              <nav aria-label="移动端导航" className="flex h-11 shrink-0 items-center justify-between gap-2 px-2 md:hidden">
                <SidebarTrigger />
                <span className="truncate text-sm font-medium">{runtime.appName}</span>
                <Button variant="ghost" size="sm" className="transition-none" onClick={() => openSettings("general")}>
                  设置
                </Button>
              </nav>
            )}
            <div className="flex min-h-0 flex-1 bg-sidebar">
              <AppSidebar
                runtime={runtime}
                titleBarVisible={titleBarVisible}
                environmentMenu={environment && <EnvironmentMenu {...environment} />}
                cloudStatus={cloudStatus}
                activeSection={activeSection}
                settingsOpen={settingsOpen}
                onSectionChange={setActiveSection}
                onOpenSettings={openSettings}
                onNewConversation={openNewConversation}
                selectedConversation={selectedConversation}
                conversationLists={conversationLists}
                onRemoveProject={(project) => closeProject(project.id)}
                onSelectDailyConversation={(conversation) => openConversation(undefined, conversation)}
                onSelectProjectConversation={(conversation, project) => openConversation(project, conversation)}
                onCloseConversation={(conversation, project) => closeSession(conversation.id, project?.id)}
                onCreateProjectConversation={openConversation}
              />
              <SidebarInset
                id={activeSection === "agent" ? "conversation-panel" : undefined}
                aria-labelledby={tabsVisible && tabs.tabs.length > 0 ? `conversation-tab-${active.id}` : undefined}
                aria-busy={activeSection === "agent" && restoring && !active.failed}
                className={cn("min-w-0 overflow-hidden rounded-tl-none", titleBarVisible && "border-t border-sidebar-header-border")}
              >
                {activeSection === "agent" && restoring && active.failed && (
                  <div className="grid flex-1 place-items-center">
                    <Button variant="outline" size="sm" className="transition-none" onClick={tabs.retry}>重新加载对话</Button>
                  </div>
                )}
                {activeSection === "agent" && !restoring && (
                  <AgentWorkspacePanel
                    runtime={runtime}
                    tabId={active.id}
                    draft={active.draft}
                    toolCache={toolCache}
                    appName={runtime.appName}
                    projectName={selectedProject?.name}
                    projectId={selectedProject?.id}
                    selectedConversation={selectedConversation}
                    selectedHostId={selectedProject?.hostId ?? selectedConversation?.hostId}
                    selectedCwd={selectedProject?.path ?? selectedConversation?.cwd}
                    modelSettingsRevision={modelSettingsRevision}
                    cloudOnline={cloudStatus === "已连接"}
                    snapshotRevision={snapshotRevision}
                    onOpenModelSettings={() => openSettings("models")}
                    onSelectProject={selectProject}
                    onChooseRemoteHost={runtime.remoteHosts ? openSshHostSettings : undefined}
                    onFirstPrompt={tabs.setFirstPrompt}
                    onConversationCreated={tabs.attachConversation}
                    onForkConversation={forkConversation}
                    onStartTurn={(conversation, message, model, requestId) => conversationLists.startTurn(selectedProject, conversation, message, model, requestId)}
                  />
                )}
                {activeSection !== "agent" && (
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="mx-auto w-full max-w-4xl">
                      {activeSection === "capabilities" && <CapabilityCenterPanel />}
                      {activeSection === "ui-showcase" && (
                        <Suspense fallback={null}><UiShowcasePanel theme={theme} /></Suspense>
                      )}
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
