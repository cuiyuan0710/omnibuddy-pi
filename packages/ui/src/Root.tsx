import { useCallback, useState } from "react";
import type { CSSProperties } from "react";
import { Toaster } from "@/components/ui/sonner";

import { AppInfoPanel } from "@/features/about/app-info-panel";
import { UpdatePrompt } from "@/features/about/update-prompt";
import { AppSidebar, type WorkspaceSection } from "@/components/app/app-sidebar";
import { AppTitleBar } from "@/components/app/app-title-bar";
import { SettingsDialog } from "@/components/app/settings-dialog";
import { useSettingsCache } from "@/components/app/settings/use-settings-cache";
import { AgentWorkspacePanel } from "@/features/agent/agent-workspace-panel";
import { CapabilityCenterPanel } from "@/features/capabilities/capability-center-panel";
import { UiShowcasePanel } from "@/features/showcase/ui-showcase-panel";
import {
  SidebarInset,
  SidebarProvider,
} from "./components/ui/sidebar";
import { TooltipProvider } from "./components/ui/tooltip";
import { ResolvedThemeContext, useTheme } from "@/hooks/use-theme";
import type { AgentToolSettings, ConversationSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { useShellStore } from "@/stores/shell-store";

interface RootProps {
  runtime: UiRuntime;
}

/** 展开宽度 = 一级图标轨道 + 二级面板；收起后只剩轨道（--sidebar-width-icon）。 */
const SIDEBAR_WIDTH_STYLE = {
  "--sidebar-width": "calc(var(--sidebar-width-icon) + 16rem)",
  "--sidebar-width-icon": "3.125rem",
} as CSSProperties;

/** Compose the desktop workspace shell and its independent views. */
export function Root({ runtime }: RootProps) {
  const { theme } = useTheme();
  const sidebarExpanded = useShellStore((state) => state.sidebarExpanded);
  const setSidebarExpanded = useShellStore((state) => state.setSidebarExpanded);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>("agent");
  const [selectedProject, setSelectedProject] = useState<WorkspaceProject>();
  const [selectedConversation, setSelectedConversation] = useState<ConversationSummary>();
  const [selectedRemote, setSelectedRemote] = useState<{ hostId: string; cwd: string }>();
  const [projectRefreshToken, setProjectRefreshToken] = useState(0);
  const [modelSettingsRevision, setModelSettingsRevision] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const toolCache = useSettingsCache<AgentToolSettings>();
  const [settingsEntry, setSettingsEntry] = useState<"general" | "ssh-hosts">("general");
  const handleConversationRunEnded = useCallback(() => {
    setProjectRefreshToken((value) => value + 1);
  }, []);
  // 宿主不提供窗口能力（浏览器构建）时整条标题栏不渲染。
  const windowControls = runtime.windowControls;

  function openNewConversation(project?: WorkspaceProject): void {
    setSelectedProject(project);
    setSelectedRemote(project?.hostId ? { hostId: project.hostId, cwd: project.path } : undefined);
    setSelectedConversation(undefined);
    setActiveSection("agent");
  }

  function openSshHostSettings(): void {
    setSettingsEntry("ssh-hosts");
    setSettingsOpen(true);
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
    }

    setSelectedProject(project);
    setSelectedRemote(project.hostId ? { hostId: project.hostId, cwd: project.path } : undefined);
    setSelectedConversation(undefined);
    setActiveSection("agent");
    return true;
  }

  return (
    <ResolvedThemeContext value={theme}>
      <div className="flex h-svh w-full flex-col overflow-hidden">
        <TooltipProvider delay={250}>
          <UpdatePrompt updater={runtime.updater} appName={runtime.appName} />
          <SettingsDialog
            runtime={runtime}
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
            {windowControls
              ? <AppTitleBar controls={windowControls} platform={runtime.platform} />
              : null}
            <div className="flex min-h-0 flex-1 bg-sidebar">
              <AppSidebar
                runtime={runtime}
                activeSection={activeSection}
                settingsOpen={settingsOpen}
                onSectionChange={setActiveSection}
                onOpenSettings={() => {
                  setSettingsEntry("general");
                  setSettingsOpen(true);
                }}
                onNewConversation={() => openNewConversation()}
                selectedConversation={selectedConversation}
                refreshToken={projectRefreshToken}
                projectRefreshToken={projectRefreshToken}
                onSelectProject={(project) => {
                  setSelectedProject(project);
                  setSelectedRemote(project?.hostId ? { hostId: project.hostId, cwd: project.path } : undefined);
                  setSelectedConversation(undefined);
                  setActiveSection("agent");
                }}
                onSelectRemoteWorkspace={(project) => {
                  if (!project.hostId) return;
                  setSelectedProject(project);
                  setSelectedRemote({ hostId: project.hostId, cwd: project.path });
                  setSelectedConversation(undefined);
                  setProjectRefreshToken((value) => value + 1);
                  setActiveSection("agent");
                }}
                onRemoveProject={(project) => {
                  if (selectedProject?.id !== project.id) return;
                  setSelectedProject(undefined);
                  setSelectedRemote(undefined);
                  setSelectedConversation(undefined);
                }}
                onOpenSshSettings={openSshHostSettings}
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
                  if (selectedConversation?.id === conversation.id
                    && selectedConversation.cwd === conversation.cwd
                    && selectedConversation.hostId === conversation.hostId) {
                    setSelectedConversation(undefined);
                  }
                }}
                onCreateProjectConversation={openNewConversation}
              />
              <SidebarInset className="min-w-0 overflow-hidden rounded-tl-none border-t border-sidebar-header-border">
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
                    onSelectProject={selectProject}
                    onChooseRemoteHost={runtime.remoteHosts ? openSshHostSettings : undefined}
                    onConversationRunEnded={handleConversationRunEnded}
                    onConversationCreated={(conversation) => {
                      setSelectedConversation(conversation);
                      setProjectRefreshToken((value) => value + 1);
                    }}
                  />
                ) : (
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="mx-auto w-full max-w-4xl">
                      {activeSection === "capabilities" && <CapabilityCenterPanel />}
                      {activeSection === "ui-showcase" && <UiShowcasePanel theme={theme} />}
                      {activeSection === "about" && <AppInfoPanel runtime={runtime} />}
                    </div>
                  </div>
                )}
              </SidebarInset>
            </div>
          </SidebarProvider>
        </TooltipProvider>
      </div>
      <Toaster position="bottom-right" theme={theme} />
    </ResolvedThemeContext>
  );
}
