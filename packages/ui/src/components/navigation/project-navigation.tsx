import { useEffect, useRef, useState } from "react";
import { Ellipsis, Folder, FolderOpen, SquarePen, Trash2 } from "lucide-react";
import type { ConversationSummary, RemoteWorkspaceSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { toast } from "sonner";

import { AddProjectMenu } from "./add-project-menu";
import { NavigationEmptyRow } from "./navigation-empty-row";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { userFacingError } from "@/lib/user-facing-error";

interface ProjectNavigationProps {
  runtime: UiRuntime;
  selectedConversationId?: string;
  refreshToken: number;
  projectRefreshToken: number;
  onSelectProject: (project: WorkspaceProject | undefined) => void;
  onSelectRemoteWorkspace: (project: WorkspaceProject) => void;
  onRemoveProject: (project: WorkspaceProject) => void;
  onOpenSshSettings: () => void;
  onSelectConversation: (conversation: ConversationSummary, project: WorkspaceProject) => void;
  onCreateConversation: (project: WorkspaceProject) => void;
}

/** Project rows toggle their conversation list; choosing a project remains a composer action. */
export function ProjectNavigation({
  runtime,
  selectedConversationId,
  refreshToken,
  projectRefreshToken,
  onSelectProject,
  onSelectRemoteWorkspace,
  onRemoveProject,
  onOpenSshSettings,
  onSelectConversation,
  onCreateConversation,
}: ProjectNavigationProps) {
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [conversationsByProject, setConversationsByProject] = useState<Record<string, ConversationSummary[]>>({});
  const [conversationLoadStateByProject, setConversationLoadStateByProject] = useState<Record<string, "loading" | "connecting" | "loaded" | "error" | "unavailable">>({});
  const [remoteHostNames, setRemoteHostNames] = useState<Record<string, string>>({});
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const initializedExpansion = useRef(false);
  const remoteProjectConnections = useRef(new Map<string, Promise<boolean>>());

  useEffect(() => {
    let active = true;
    setProjectsLoading(true);
    setError("");
    if (!runtime.projects) {
      setProjects([]);
      setProjectsLoading(false);
      return () => { active = false; };
    }
    void runtime.projects.list().then(
      (items) => {
        if (!active) return;
        setProjects(items);
        setProjectsLoading(false);
        if (!initializedExpansion.current) {
          initializedExpansion.current = true;
          setExpandedProjectIds(new Set(items.filter((item) => !item.hostId).map((item) => item.id)));
        }
      },
      () => {
        if (!active) return;
        setError("项目加载失败");
        setProjectsLoading(false);
      },
    );
    return () => { active = false; };
  }, [runtime.projects, projectRefreshToken]);

  useEffect(() => {
    let active = true;
    if (!runtime.conversations || projects.length === 0) {
      setConversationsByProject({});
      setConversationLoadStateByProject({});
      setRemoteHostNames({});
      return () => { active = false; };
    }
    setConversationLoadStateByProject(Object.fromEntries(projects.map((project) => [project.id, "loading" as const])));
    void (async () => {
      const remoteHosts = runtime.remoteHosts && projects.some((project) => project.hostId)
        ? await runtime.remoteHosts.list().catch(() => [])
        : [];
      if (active) setRemoteHostNames(Object.fromEntries(remoteHosts.map((host) => [host.id, host.label])));
      const entries = await Promise.all(projects.map(async (project) => {
        if (project.hostId) {
          const host = remoteHosts.find((item) => item.id === project.hostId);
          if (!host || host.status !== "connected" || host.runtimeStatus !== "ready") {
            return [project.id, [] as ConversationSummary[], "unavailable"] as const;
          }
        }
        try {
          const conversations = project.hostId
            ? await runtime.conversations!.list(undefined, project.hostId, project.path)
            : await runtime.conversations!.list(project.id);
          return [project.id, conversations, "loaded"] as const;
        } catch {
          return [project.id, [] as ConversationSummary[], "error"] as const;
        }
      }));
      if (!active) return;
      setConversationsByProject(Object.fromEntries(entries.map(([id, conversations]) => [id, conversations])));
      setConversationLoadStateByProject(Object.fromEntries(entries.map(([id, , status]) => [id, status])));
    })();
    return () => { active = false; };
  }, [projects, refreshToken, projectRefreshToken, runtime.conversations, runtime.remoteHosts]);

  async function addProject(): Promise<void> {
    if (!runtime.projects) return;
    setError("");
    try {
      const project = await runtime.projects.choose();
      if (!project) return;
      setProjects((current) => current.some((item) => item.id === project.id) ? current : [...current, project]);
      setExpandedProjectIds((current) => new Set(current).add(project.id));
      onSelectProject(project);
    } catch {
      setError("无法添加项目文件夹");
    }
  }

  async function selectRemoteWorkspace(hostId: string, workspace: RemoteWorkspaceSummary): Promise<void> {
    try {
      if (!runtime.projects) return;
      const project = await runtime.projects.addRemoteWorkspace(hostId, workspace);
      setProjects((current) => current.some((item) => item.id === project.id) ? current : [...current, project]);
      setExpandedProjectIds((current) => new Set(current).add(project.id));
      onSelectRemoteWorkspace(project);
    } catch (reason) {
      toast.error("无法保存远程项目", { description: userFacingError(reason, "请重试。") });
    }
  }

  function connectRemoteProject(project: WorkspaceProject): Promise<boolean> {
    if (!project.hostId || !runtime.remoteHosts || !runtime.conversations) return Promise.resolve(false);
    const pending = remoteProjectConnections.current.get(project.id);
    if (pending) return pending;

    const operation = (async () => {
      setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "connecting" }));
      try {
        const host = await runtime.remoteHosts!.connect(project.hostId!);
        if (host.hostKeyVerification || host.status !== "connected" || host.runtimeStatus !== "ready") {
          setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "unavailable" }));
          onOpenSshSettings();
          return false;
        }
        setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "loading" }));
        const conversations = await runtime.conversations!.list(undefined, project.hostId, project.path);
        setConversationsByProject((current) => ({ ...current, [project.id]: conversations }));
        setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "loaded" }));
        return true;
      } catch {
        setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "error" }));
        return false;
      }
    })();

    remoteProjectConnections.current.set(project.id, operation);
    void operation.finally(() => {
      if (remoteProjectConnections.current.get(project.id) === operation) {
        remoteProjectConnections.current.delete(project.id);
      }
    });
    return operation;
  }

  async function createProjectConversation(project: WorkspaceProject): Promise<void> {
    if (project.hostId && !(await connectRemoteProject(project))) return;
    onCreateConversation(project);
  }

  async function openProjectConversation(project: WorkspaceProject, conversation: ConversationSummary): Promise<void> {
    if (project.hostId && !(await connectRemoteProject(project))) return;
    onSelectConversation(conversation, project);
  }

  async function removeRemoteProject(project: WorkspaceProject): Promise<void> {
    if (!runtime.projects || !project.hostId) return;
    try {
      await runtime.projects.remove(project.id);
      setProjects((current) => current.filter((item) => item.id !== project.id));
      setConversationsByProject((current) => {
        const next = { ...current };
        delete next[project.id];
        return next;
      });
      setExpandedProjectIds((current) => {
        const next = new Set(current);
        next.delete(project.id);
        return next;
      });
      onRemoveProject(project);
    } catch {
      setError("无法从项目列表移除远程项目");
    }
  }

  function toggleExpanded(projectId: string): void {
    setExpandedProjectIds((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }

  function handleProjectClick(project: WorkspaceProject): void {
    if (!project.hostId) {
      toggleExpanded(project.id);
      return;
    }
    if (expandedProjectIds.has(project.id)) {
      toggleExpanded(project.id);
      return;
    }
    setExpandedProjectIds((current) => new Set(current).add(project.id));
    void connectRemoteProject(project);
  }

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:px-1">
      <SidebarGroupLabel className="peer/project-label w-full pr-8 text-[13px] font-normal text-sidebar-foreground">项目</SidebarGroupLabel>
      <AddProjectMenu
        runtime={runtime}
        onAddLocalProject={addProject}
        onSelectRemoteWorkspace={async (hostId, workspace) => { await selectRemoteWorkspace(hostId, workspace); }}
        onOpenSshSettings={onOpenSshSettings}
      />
      <SidebarGroupContent>
        {projectsLoading && projects.length === 0 ? <NavigationEmptyRow>正在加载项目…</NavigationEmptyRow>
          : projects.length === 0 ? <NavigationEmptyRow>{error || "点击 + 添加项目文件夹"}</NavigationEmptyRow> : (
          <SidebarMenu className="gap-0.5">
            {projects.map((project) => {
              const expanded = expandedProjectIds.has(project.id);
              const projectConversations = conversationsByProject[project.id] ?? [];
              const conversationLoadState = conversationLoadStateByProject[project.id] ?? "loading";
              return (
                <SidebarMenuItem key={project.id}>
                  <div className="group/project-row relative">
                    <HoverCard>
                      <HoverCardTrigger
                        delay={500}
                        closeDelay={150}
                        render={
                          <SidebarMenuButton
                            type="button"
                            className="min-w-0 justify-start pr-14 group-hover/project-row:bg-sidebar-accent"
                            aria-label={`${expanded ? "收起" : "展开"}${project.name}${project.hostId ? "（远程）" : ""}`}
                            aria-expanded={expanded}
                            onClick={() => handleProjectClick(project)}
                          />
                        }
                      >
                        {expanded
                          ? <FolderOpen aria-hidden="true" />
                          : <Folder aria-hidden="true" />}
                        <span className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="truncate">{project.name}</span>
                          {project.hostId ? <span className="shrink-0 rounded-sm bg-sidebar-accent px-1 text-[10px] leading-4 text-muted-foreground">R</span> : null}
                        </span>
                      </HoverCardTrigger>
                      <HoverCardContent side="right" align="start" sideOffset={0} className="w-52 rounded-lg border-0 bg-popover p-2 text-popover-foreground shadow-md ring-0 ring-foreground/10">
                        <div className="mb-2 flex min-w-0 items-center gap-1.5 text-sm font-medium">
                          <FolderOpen aria-hidden="true" className="size-4 shrink-0" />
                          <span className="truncate">{project.name}</span>
                        </div>
                        <div role="separator" aria-orientation="horizontal" className="settings-nav-divider-horizontal -mx-3 my-2" />
                        <div className="grid gap-1.5 text-xs">
                          <span className="truncate">{project.hostId ? remoteHostNames[project.hostId] ? `远程主机 · ${remoteHostNames[project.hostId]}` : "远程主机" : "本机"}</span>
                          <span className="break-all font-mono text-[11px] leading-relaxed">{project.path}</span>
                        </div>
                      </HoverCardContent>
                    </HoverCard>
                    <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
                      {project.hostId ? (
                        <DropdownMenu>
                          <Tooltip>
                            <TooltipTrigger render={<DropdownMenuTrigger render={<button type="button" aria-label={`${project.name} 更多操作`} className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/project-row:opacity-100 group-has-[:focus-visible]/project-row:opacity-100" />} />}>
                              <Ellipsis aria-hidden="true" className="size-3" />
                            </TooltipTrigger>
                            <TooltipContent side="top">更多操作</TooltipContent>
                          </Tooltip>
                          <DropdownMenuContent align="end" animated={false} className="min-w-40">
                            <DropdownMenuItem onClick={() => void removeRemoteProject(project)}>
                              <Trash2 aria-hidden="true" />从项目列表移除
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : (
                        <Tooltip>
                          <TooltipTrigger render={<button type="button" aria-label={`${project.name} 更多操作`} className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/project-row:opacity-100 group-has-[:focus-visible]/project-row:opacity-100" />}>
                            <Ellipsis aria-hidden="true" className="size-3" />
                          </TooltipTrigger>
                          <TooltipContent side="top">更多操作</TooltipContent>
                        </Tooltip>
                      )}
                      <Tooltip>
                        <TooltipTrigger render={<button
                          type="button"
                          aria-label={`在${project.name}中新建对话`}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/project-row:opacity-100 group-has-[:focus-visible]/project-row:opacity-100"
                          onClick={() => void createProjectConversation(project)}
                        />}>
                          <SquarePen aria-hidden="true" className="size-3" />
                        </TooltipTrigger>
                        <TooltipContent side="top">在此项目中新建对话</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                  {expanded && projectConversations.length > 0 ? (
                    <SidebarMenu className="mt-0.5 gap-0.5">
                      {projectConversations.map((conversation) => (
                        <SidebarMenuItem key={conversation.id}>
                          <SidebarMenuButton
                            type="button"
                            className="pl-8"
                            isActive={conversation.id === selectedConversationId}
                            title={conversation.cwd}
                            onClick={() => void openProjectConversation(project, conversation)}
                          >
                            <span>{conversation.title}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  ) : null}
                  {expanded && conversationLoadState === "connecting" && projectConversations.length === 0 ? (
                    <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                      正在连接远程主机…
                    </span>
                  ) : null}
                  {expanded && conversationLoadState === "loading" && projectConversations.length === 0 ? (
                    <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                      正在加载对话…
                    </span>
                  ) : null}
                  {expanded && conversationLoadState === "error" ? (
                    project.hostId ? (
                      <div className="flex items-center gap-2 py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                        <span>连接失败</span>
                        <button type="button" className="text-sidebar-foreground underline underline-offset-2" onClick={() => void connectRemoteProject(project)}>重试</button>
                      </div>
                    ) : (
                      <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                        对话加载失败
                      </span>
                    )
                  ) : null}
                  {expanded && conversationLoadState === "unavailable" ? (
                    <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                      远程主机就绪后显示对话
                    </span>
                  ) : null}
                  {expanded && conversationLoadState === "loaded" && projectConversations.length === 0 ? (
                    <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                      暂无对话
                    </span>
                  ) : null}
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        )}
        {error && projects.length > 0 ? <NavigationEmptyRow>{error}</NavigationEmptyRow> : null}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
