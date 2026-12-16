import { useEffect, useRef, useState } from "react";
import { Copy, Ellipsis, Folder, FolderOpen, SquarePen, Trash2 } from "lucide-react";
import type { ConversationControls, ConversationSummary, RemoteWorkspaceSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { toast } from "sonner";

import { AddProjectMenu } from "./add-project-menu";
import { ConversationNavigationItem, orderPinnedConversations } from "./conversation-navigation-item";
import { NavigationEmptyRow } from "./navigation-empty-row";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { userFacingError } from "@/lib/user-facing-error";
import { useShellStore } from "@/stores/shell-store";

interface ProjectNavigationProps {
  runtime: UiRuntime;
  selectedConversation?: ConversationSummary;
  refreshToken: number;
  projectRefreshToken: number;
  onSelectProject: (project: WorkspaceProject | undefined) => void;
  onSelectRemoteWorkspace: (project: WorkspaceProject) => void;
  onRemoveProject: (project: WorkspaceProject) => void;
  onOpenSshSettings: () => void;
  onSelectConversation: (conversation: ConversationSummary, project: WorkspaceProject) => void;
  onConversationDeleted: (conversation: ConversationSummary, project: WorkspaceProject) => void;
  onCreateConversation: (project: WorkspaceProject) => void;
}

const EMPTY_PINNED_IDS: string[] = [];

interface ProjectRemoval {
  project: WorkspaceProject;
  conversationsToDelete?: "loading" | ConversationSummary[];
}

function projectRemovalDescription({ project, conversationsToDelete }: ProjectRemoval): string {
  const action = `将从列表中移除“${project.name}”`;
  if (!conversationsToDelete) return `${action}，保留项目文件夹、会话及其历史记录。`;
  if (conversationsToDelete === "loading") return `${action}，保留项目文件夹。正在读取会话列表…`;
  if (!conversationsToDelete.length) return `${action}，保留项目文件夹。该项目暂无会话。`;
  return `${action}，保留项目文件夹。将永久删除 ${conversationsToDelete.length} 个会话及其历史记录，此操作无法撤销。`;
}

function listProjectConversations(controls: ConversationControls, project: WorkspaceProject) {
  return project.hostId
    ? controls.list(undefined, project.hostId, project.path)
    : controls.list(project.id);
}

async function connectRemoteHost(remoteHosts: UiRuntime["remoteHosts"], hostId: string): Promise<boolean> {
  const host = await remoteHosts?.connect(hostId);
  return host?.status === "connected" && host.runtimeStatus === "ready" && !host.hostKeyVerification;
}

/** Project rows toggle their conversation list; choosing a project remains a composer action. */
export function ProjectNavigation({
  runtime,
  selectedConversation,
  refreshToken,
  projectRefreshToken,
  onSelectProject,
  onSelectRemoteWorkspace,
  onRemoveProject,
  onOpenSshSettings,
  onSelectConversation,
  onConversationDeleted,
  onCreateConversation,
}: ProjectNavigationProps) {
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [conversationsByProject, setConversationsByProject] = useState<Record<string, ConversationSummary[]>>({});
  const [conversationLoadStateByProject, setConversationLoadStateByProject] = useState<Record<string, "loading" | "connecting" | "loaded" | "error" | "unavailable">>({});
  const [remoteHostNames, setRemoteHostNames] = useState<Record<string, string>>({});
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(new Set());
  const [openProjectMenuId, setOpenProjectMenuId] = useState<string | null>(null);
  const [projectRemoval, setProjectRemoval] = useState<ProjectRemoval | null>(null);
  const conversationsToDelete = projectRemoval?.conversationsToDelete;
  const deletionCount = Array.isArray(conversationsToDelete) ? conversationsToDelete.length : 0;
  const [removingProject, setRemovingProject] = useState(false);
  const pinnedConversations = useShellStore((state) => state.pinnedConversations);
  const setPinnedConversations = useShellStore((state) => state.setPinnedConversations);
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
          const conversations = await listProjectConversations(runtime.conversations!, project);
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

  useEffect(() => {
    const controls = runtime.conversations;
    if (projectRemoval?.conversationsToDelete !== "loading" || !controls) return;
    const { project } = projectRemoval;
    let active = true;
    void (async () => {
      try {
        if (project.hostId && !(await connectRemoteHost(runtime.remoteHosts, project.hostId))) {
          throw new Error("请在 SSH 设置中连接远程主机并确认运行环境已就绪。");
        }
        if (!active) return;
        const conversations = await listProjectConversations(controls, project);
        if (active) setProjectRemoval({ project, conversationsToDelete: conversations });
      } catch (reason) {
        if (!active) return;
        setProjectRemoval({ project });
        toast.error(project.hostId ? "无法读取远程项目会话" : "无法读取项目会话", {
          description: `${userFacingError(reason, "请重试。")} 仍可仅从列表移除项目。`,
        });
      }
    })();
    return () => { active = false; };
  }, [projectRemoval, runtime.conversations, runtime.remoteHosts]);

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
        if (!(await connectRemoteHost(runtime.remoteHosts, project.hostId!))) {
          setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "unavailable" }));
          onOpenSshSettings();
          return false;
        }
        setConversationLoadStateByProject((current) => ({ ...current, [project.id]: "loading" }));
        const conversations = await listProjectConversations(runtime.conversations!, project);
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

  async function deleteProjectConversations(project: WorkspaceProject, confirmed: ConversationSummary[]): Promise<boolean> {
    if (!runtime.conversations) return false;
    const currentConversations = await listProjectConversations(runtime.conversations, project);
    const sameConversations = currentConversations.length === confirmed.length
      && currentConversations.every((conversation) => confirmed.some((item) =>
        item.id === conversation.id && item.cwd === conversation.cwd && item.hostId === conversation.hostId));
    if (!sameConversations) {
      setProjectRemoval({ project, conversationsToDelete: currentConversations });
      toast.info("项目会话列表已变化，请核对数量后再次确认。");
      return false;
    }

    const deleted: ConversationSummary[] = [];
    const failures: unknown[] = [];
    for (const conversation of currentConversations) {
      try {
        await runtime.conversations.remove(conversation.id, conversation.cwd, project.hostId);
        deleted.push(conversation);
      } catch (reason) {
        failures.push(reason);
      }
    }

    if (deleted.length > 0) {
      const deletedIds = new Set(deleted.map((conversation) => conversation.id));
      setConversationsByProject((current) => ({
        ...current,
        [project.id]: (current[project.id] ?? []).filter((conversation) => !deletedIds.has(conversation.id)),
      }));
      setPinnedConversations(
        project.id,
        (pinnedConversations[project.id] ?? []).filter((id) => !deletedIds.has(id)),
      );
      for (const conversation of deleted) onConversationDeleted(conversation, project);
    }

    if (failures.length > 0) {
      const failureDescription = userFacingError(failures[0], "请重试。");
      toast.error("部分会话删除失败", {
        description: `${deleted.length} 个已删除，${failures.length} 个未删除。项目仍保留在列表中。${failureDescription}`,
      });
      setProjectRemoval(null);
      return false;
    }
    return true;
  }

  async function removeProject(): Promise<void> {
    if (!runtime.projects || !projectRemoval || removingProject || conversationsToDelete === "loading") return;
    const { project } = projectRemoval;
    setRemovingProject(true);
    try {
      if (conversationsToDelete && !(await deleteProjectConversations(project, conversationsToDelete))) return;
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
      setProjectRemoval(null);
      toast.success(deletionCount ? `已移除项目并删除 ${deletionCount} 个会话` : "已移除项目");
    } catch (reason) {
      toast.error("无法移除项目", { description: userFacingError(reason, "请重试。") });
    } finally {
      setRemovingProject(false);
    }
  }

  async function copyProjectPath(project: WorkspaceProject): Promise<void> {
    try {
      await navigator.clipboard.writeText(project.path);
      toast.success("已复制项目路径");
    } catch (reason) {
      toast.error("无法复制项目路径", { description: userFacingError(reason, "请重试。") });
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
      <SidebarGroupLabel className="peer/project-label w-full pr-8 text-sm font-normal text-sidebar-foreground">项目</SidebarGroupLabel>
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
              const projectMenuOpen = openProjectMenuId === project.id;
              const projectConversations = conversationsByProject[project.id] ?? [];
              const pinnedIds = pinnedConversations[project.id] ?? EMPTY_PINNED_IDS;
              const orderedProjectConversations = orderPinnedConversations(projectConversations, pinnedIds);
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
                            className={`min-w-0 justify-start pr-14 group-hover/project-row:bg-sidebar-accent ${projectMenuOpen ? "bg-sidebar-accent text-sidebar-accent-foreground" : ""}`}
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
                      <DropdownMenu
                        open={projectMenuOpen}
                        onOpenChange={(open) =>
                          setOpenProjectMenuId((current) =>
                            open ? project.id : current === project.id ? null : current,
                          )
                        }
                      >
                        <Tooltip>
                          <TooltipTrigger render={<DropdownMenuTrigger render={<button type="button" aria-label={`${project.name} 更多操作`} className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/project-row:opacity-100 group-has-[:focus-visible]/project-row:opacity-100" />} />}>
                            <Ellipsis aria-hidden="true" className="size-3" />
                          </TooltipTrigger>
                          <TooltipContent side="top">更多操作</TooltipContent>
                        </Tooltip>
                        <DropdownMenuContent align="end" animated={false} className="min-w-40">
                          <DropdownMenuItem onClick={() => void copyProjectPath(project)}>
                            <Copy aria-hidden="true" />复制项目路径
                          </DropdownMenuItem>
                          <DropdownMenuSeparator className="mx-1" />
                          <DropdownMenuItem variant="destructive" onClick={() => setProjectRemoval({ project })}>
                            <Trash2 aria-hidden="true" />移除项目
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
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
                      {orderedProjectConversations.map((conversation) => (
                        <ConversationNavigationItem
                          key={conversation.id}
                          runtime={runtime}
                          conversation={conversation}
                          groupId={project.id}
                          isPinned={pinnedIds.includes(conversation.id)}
                          isActive={conversation.id === selectedConversation?.id
                            && conversation.cwd === selectedConversation.cwd
                            && conversation.hostId === selectedConversation.hostId}
                          className="pl-8"
                          onSelect={() => void openProjectConversation(project, conversation)}
                          onDeleted={() => {
                            setConversationsByProject((current) => ({
                              ...current,
                              [project.id]: (current[project.id] ?? []).filter((item) => item.id !== conversation.id),
                            }));
                            onConversationDeleted(conversation, project);
                          }}
                        />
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
      <AlertDialog
        open={Boolean(projectRemoval)}
        onOpenChange={(open) => { if (!open && !removingProject) setProjectRemoval(null); }}
      >
        <AlertDialogContent
          size="sm"
          overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
          className="corner-squircle [&_button]:rounded-[var(--radius)] flex max-h-[min(74vh,44rem)] w-[min(440px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
        >
          <AlertDialogHeader className="grid gap-2 px-5 pt-5 pb-0 text-left place-items-start">
            <AlertDialogTitle className="text-sm font-semibold">移除项目？</AlertDialogTitle>
            <AlertDialogDescription aria-live="polite" className="break-all">
              {projectRemoval && projectRemovalDescription(projectRemoval)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {projectRemoval && runtime.conversations ? (
            <label className="mx-5 mt-4 flex items-center gap-2 text-sm">
              <Checkbox
                className="transition-none"
                checked={conversationsToDelete !== undefined}
                disabled={removingProject}
                onCheckedChange={(checked) => setProjectRemoval({
                  project: projectRemoval.project,
                  conversationsToDelete: checked ? "loading" : undefined,
                })}
              />
              同时删除项目下的所有会话{projectRemoval.project.hostId ? "（需连接远程主机）" : ""}
            </label>
          ) : null}
          <AlertDialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-b-[var(--dialog-radius)] border-0 bg-transparent p-5 pt-4">
            <AlertDialogCancel size="sm" disabled={removingProject}>取消</AlertDialogCancel>
            <AlertDialogAction size="sm" variant="destructive-solid" disabled={removingProject || conversationsToDelete === "loading"} onClick={() => void removeProject()}>
              <Trash2 aria-hidden="true" />
              {deletionCount ? "移除并删除会话" : "移除项目"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarGroup>
  );
}
