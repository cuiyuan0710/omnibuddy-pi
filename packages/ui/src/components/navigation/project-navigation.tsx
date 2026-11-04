import { useEffect, useRef, useState } from "react";
import { Ellipsis, Folder, FolderOpen, MessageSquare, Plus, SquarePen } from "lucide-react";
import type { ConversationSummary, UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";

import { NavigationEmptyRow } from "./navigation-empty-row";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

interface ProjectNavigationProps {
  runtime: UiRuntime;
  selectedConversationId?: string;
  refreshToken: number;
  projectRefreshToken: number;
  onSelectProject: (project: WorkspaceProject | undefined) => void;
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
  onSelectConversation,
  onCreateConversation,
}: ProjectNavigationProps) {
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [conversationsByProject, setConversationsByProject] = useState<Record<string, ConversationSummary[]>>({});
  const [conversationLoadStateByProject, setConversationLoadStateByProject] = useState<Record<string, "loading" | "loaded" | "error">>({});
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const initializedExpansion = useRef(false);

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
          setExpandedProjectIds(new Set(items.map((item) => item.id)));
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
      return () => { active = false; };
    }
    setConversationLoadStateByProject(Object.fromEntries(projects.map((project) => [project.id, "loading" as const])));
    void Promise.all(projects.map(async (project) => {
      try {
        return [project.id, await runtime.conversations!.list(project.id), "loaded"] as const;
      } catch {
        return [project.id, [] as ConversationSummary[], "error"] as const;
      }
    })).then((entries) => {
      if (!active) return;
      setConversationsByProject(Object.fromEntries(entries.map(([id, conversations]) => [id, conversations])));
      setConversationLoadStateByProject(Object.fromEntries(entries.map(([id, , status]) => [id, status])));
    });
    return () => { active = false; };
  }, [projects, refreshToken, runtime.conversations]);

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

  function toggleExpanded(projectId: string): void {
    setExpandedProjectIds((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:px-1">
      <SidebarGroupLabel className="peer/project-label w-full pr-8 text-[13px] font-normal text-sidebar-foreground">项目</SidebarGroupLabel>
      <SidebarGroupAction
        type="button"
        className="top-4 right-3 w-4 opacity-0 transition-none peer-hover/project-label:opacity-100 hover:opacity-100 focus-visible:opacity-100 [&>svg]:size-3"
        aria-label="添加项目文件夹"
        title="添加项目文件夹"
        disabled={!runtime.projects}
        onClick={() => void addProject()}
      >
        <Plus aria-hidden="true" />
      </SidebarGroupAction>
      <SidebarGroupContent>
        {projectsLoading && projects.length === 0 ? <NavigationEmptyRow>正在加载项目…</NavigationEmptyRow>
          : projects.length === 0 ? <NavigationEmptyRow>{error || "点击 + 添加项目文件夹"}</NavigationEmptyRow> : (
          <SidebarMenu>
            {projects.map((project) => {
              const expanded = expandedProjectIds.has(project.id);
              const projectConversations = conversationsByProject[project.id] ?? [];
              const conversationLoadState = conversationLoadStateByProject[project.id] ?? "loading";
              return (
                <SidebarMenuItem key={project.id}>
                  <div className="group/project-row relative">
                    <SidebarMenuButton
                      type="button"
                      className="min-w-0 justify-start pr-14 group-hover/project-row:bg-sidebar-accent"
                      title={project.path}
                      aria-label={`${expanded ? "收起" : "展开"}${project.name}`}
                      aria-expanded={expanded}
                      onClick={() => toggleExpanded(project.id)}
                    >
                      {expanded
                        ? <FolderOpen aria-hidden="true" />
                        : <Folder aria-hidden="true" />}
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                    </SidebarMenuButton>
                    <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`${project.name} 更多操作`}
                        title="更多操作"
                        className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/project-row:opacity-100 group-has-[:focus-visible]/project-row:opacity-100"
                      >
                        <Ellipsis aria-hidden="true" className="size-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`在${project.name}中新建对话`}
                        title="在此项目中新建对话"
                        className="flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/project-row:opacity-100 group-has-[:focus-visible]/project-row:opacity-100"
                        onClick={() => onCreateConversation(project)}
                      >
                        <SquarePen aria-hidden="true" className="size-4" />
                      </button>
                    </div>
                  </div>
                  {expanded && projectConversations.length > 0 ? (
                    <SidebarMenu className="mt-0.5">
                      {projectConversations.map((conversation) => (
                        <SidebarMenuItem key={conversation.id} className="pl-8">
                          <SidebarMenuButton
                            type="button"
                            size="sm"
                            isActive={conversation.id === selectedConversationId}
                            title={conversation.cwd}
                            onClick={() => onSelectConversation(conversation, project)}
                          >
                            <MessageSquare aria-hidden="true" />
                            <span>{conversation.title}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  ) : null}
                  {expanded && conversationLoadState === "loading" && projectConversations.length === 0 ? (
                    <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                      正在加载对话…
                    </span>
                  ) : null}
                  {expanded && conversationLoadState === "error" ? (
                    <span className="block py-1 pl-8 text-sm text-muted-foreground group-data-[collapsible=icon]:hidden">
                      对话加载失败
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
