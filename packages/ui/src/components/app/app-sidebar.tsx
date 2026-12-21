import { useEffect, useState, type ReactNode } from "react";
import { Cloud, Settings } from "lucide-react";
import { windowChromeConfig } from "@omnibuddy/contracts";

import { cn } from "@/lib/utils";
import type { UiRuntime } from "@omnibuddy/contracts";
import type { ConversationSummary, WorkspaceProject } from "@omnibuddy/contracts";
import type { WorkspaceSection } from "@/components/navigation/navigation-model";
import type { SettingsEntry } from "@/components/app/settings-dialog";
import { ConversationNavigation } from "@/components/navigation/conversation-navigation";
import { PrimaryNavigation, RailNavItem } from "@/components/navigation/primary-navigation";
import { ProjectNavigation } from "@/components/navigation/project-navigation";
import { SecondaryNavigation } from "@/components/navigation/secondary-navigation";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ConversationLists } from "@/stores/conversation-lists";
import {
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";

export type { WorkspaceSection } from "@/components/navigation/navigation-model";

interface AppSidebarProps {
  runtime: UiRuntime;
  environmentMenu?: ReactNode;
  cloudStatus: string;
  activeSection: WorkspaceSection;
  settingsOpen: boolean;
  onSectionChange: (section: WorkspaceSection) => void;
  onOpenSettings: (entry: SettingsEntry) => void;
  onNewConversation: () => void;
  selectedConversation?: ConversationSummary;
  conversationLists: ConversationLists;
  onRemoveProject: (project: WorkspaceProject) => void;
  onSelectDailyConversation: (conversation: ConversationSummary) => void;
  onSelectProjectConversation: (conversation: ConversationSummary, project: WorkspaceProject) => void;
  onConversationDeleted: (conversation: ConversationSummary) => void;
  onCreateProjectConversation: (project: WorkspaceProject) => void;
}

/**
 * 外层通过宽度动画逐步露出侧栏，内层始终按展开宽度排版，避免二级菜单文字逐帧换行。
 */
export function AppSidebar({
  runtime,
  environmentMenu,
  cloudStatus,
  activeSection,
  settingsOpen,
  onSectionChange,
  onOpenSettings,
  onNewConversation,
  selectedConversation,
  conversationLists,
  onRemoveProject,
  onSelectDailyConversation,
  onSelectProjectConversation,
  onConversationDeleted,
  onCreateProjectConversation,
}: AppSidebarProps) {
  const { isMobile, setOpenMobile, state, setOpen } = useSidebar();
  const [appVersion, setAppVersion] = useState("");
  const cloudLabel = appVersion ? `云环境 v${appVersion}` : "云环境";
  // 标题栏由宿主提供时侧栏让出它的高度；浏览器构建没有标题栏，整屏起算。
  const hasTitleBar = Boolean(runtime.windowControls);
  const titleBarHeightPx = hasTitleBar ? windowChromeConfig.titleBarHeightPx : 0;

  useEffect(() => {
    let active = true;
    void runtime.getAppInfo().then(
      (value) => {
        if (active) setAppVersion(value.version);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [runtime]);

  function selectSection(next: WorkspaceSection): void {
    onSectionChange(next);
    if (isMobile) {
      setOpenMobile(false);
      return;
    }
    // 收起态下点了条目要能看到对应内容，顺带展开二级面板。
    setOpen(true);
  }

  function startNewConversation(): void {
    selectSection("agent");
    onNewConversation();
  }

  return (
    <Sidebar
      collapsible="icon"
      className="overflow-hidden *:data-[sidebar=sidebar]:min-w-(--sidebar-width) *:data-[sidebar=sidebar]:flex-row"
      containerClassName="group-data-[side=left]:border-r-0"
      style={{ top: titleBarHeightPx, height: `calc(100svh - ${titleBarHeightPx}px)` }}
    >
      {/* 一级：图标轨道，收起侧栏时依然常驻。 */}
      <Sidebar
        collapsible="none"
        className="hidden w-(--sidebar-width-icon)! shrink-0 border-r border-sidebar-rail-border bg-sidebar-rail md:flex py-1"
      >
        <PrimaryNavigation />
        <SidebarFooter className="shrink-0 items-center gap-1 p-1">
          {hasTitleBar ? null : (
            <SidebarTrigger
              tooltipSide="right"
              className="text-muted-foreground hover:text-foreground"
            />
          )}
          <SidebarMenu className="items-center">
            {environmentMenu && (
              <RailNavItem
                label="官方云端环境设置"
                icon={Cloud}
                isActive={Boolean(runtime.cloud)}
                onClick={() => onOpenSettings("cloud")}
                hoverCard={{ content: environmentMenu, disabled: settingsOpen }}
              />
            )}
            <RailNavItem label="设置" icon={Settings} isActive={settingsOpen} onClick={() => onOpenSettings("general")} />
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
      {/* 二级：当前区域的条目面板，收起侧栏时整块让位给轨道。 */}
      <Sidebar
        collapsible="none"
        className={cn(
          "min-w-0 flex-1 overflow-hidden border-r border-t border-r-sidebar-border border-t-sidebar-header-border pt-1",
          "[&:not(:hover)_[data-slot=scroll-area-scrollbar]]:invisible",
          state === "collapsed" && !isMobile && "hidden",
        )}
      >
        <SidebarHeader className="shrink-0 gap-1 pt-3">
          <div className="flex items-center gap-2 px-2 pb-1" aria-label="应用信息">
            <span className="truncate text-base font-semibold">{runtime.appName}</span>
            {runtime.cloud ? (
              <Tooltip>
                <TooltipTrigger
                  type="button"
                  aria-label={`${cloudLabel}，${cloudStatus}，打开云端设置`}
                  onClick={() => {
                    if (isMobile) setOpenMobile(false);
                    onOpenSettings("cloud");
                  }}
                  className="corner-squircle -mx-1 h-6 truncate rounded-md px-1 text-xs text-muted-foreground hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                >
                  {cloudLabel}
                </TooltipTrigger>
                <TooltipContent side="bottom" className="corner-squircle flex-col items-start gap-1">
                  <span>官方云端环境 · {cloudStatus}</span>
                  <code className="max-w-full break-all">{runtime.cloud.environmentId}</code>
                </TooltipContent>
              </Tooltip>
            ) : appVersion ? (
              <span className="truncate text-xs text-muted-foreground">v{appVersion}</span>
            ) : null}
          </div>
        </SidebarHeader>
        <SecondaryNavigation
          activeSection={activeSection}
          onSectionChange={selectSection}
          onNewConversation={startNewConversation}
        />
        <ScrollArea
          className="min-h-0 min-w-0 flex-1 [&>[data-slot=scroll-area-scrollbar]]:px-0.5"
          contentProps={{ className: "flex flex-col gap-3", style: { minWidth: 0 } }}
        >
          <ProjectNavigation
            runtime={runtime}
            selectedConversation={selectedConversation}
            conversationLists={conversationLists}
            onRemoveProject={onRemoveProject}
            onOpenSshSettings={() => onOpenSettings("ssh-hosts")}
            onSelectConversation={onSelectProjectConversation}
            onConversationDeleted={onConversationDeleted}
            onCreateConversation={onCreateProjectConversation}
          />
          <ConversationNavigation
            runtime={runtime}
            conversationLists={conversationLists}
            selectedConversation={selectedConversation}
            onSelectConversation={onSelectDailyConversation}
            onConversationDeleted={onConversationDeleted}
          />
        </ScrollArea>
      </Sidebar>
    </Sidebar>
  );
}
