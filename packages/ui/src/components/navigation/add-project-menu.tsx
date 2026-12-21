import { useState, type FormEvent } from "react";
import { Computer, Folder, FolderPlus, LoaderCircle, Plus, RefreshCw, Server, Settings2 } from "lucide-react";
import type { RemoteHostSummary, RemoteWorkspaceSummary, UiRuntime } from "@omnibuddy/contracts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { SidebarGroupAction } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { userFacingError } from "@/lib/user-facing-error";

interface AddProjectMenuProps {
  runtime: UiRuntime;
  onAddLocalProject: () => Promise<void>;
  onOpenWorkspace: (name: string) => Promise<void>;
  onSelectRemoteWorkspace: (hostId: string, workspace: RemoteWorkspaceSummary) => Promise<void>;
  onOpenSshSettings: () => void;
}

type WorkspaceMenuState =
  | { status: "loading" }
  | { status: "loaded"; workspaces: RemoteWorkspaceSummary[] }
  | { status: "error"; message: string };

export function AddProjectMenu({
  runtime,
  onAddLocalProject,
  onOpenWorkspace,
  onSelectRemoteWorkspace,
  onOpenSshSettings,
}: AddProjectMenuProps) {
  const [open, setOpen] = useState(false);
  const [hosts, setHosts] = useState<RemoteHostSummary[]>([]);
  const [hostsLoading, setHostsLoading] = useState(false);
  const [hostsError, setHostsError] = useState("");
  const [workspaceStates, setWorkspaceStates] = useState<Record<string, WorkspaceMenuState>>({});
  const [createHost, setCreateHost] = useState<RemoteHostSummary>();
  const [openCloud, setOpenCloud] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);

  async function loadHosts(): Promise<void> {
    const controls = runtime.remoteHosts;
    if (!controls) return;
    setHostsLoading(true);
    setHostsError("");
    try {
      const items = await controls.list();
      setHosts(items);
    } catch (reason) {
      setHostsError(errorMessage(reason, "无法加载 SSH 主机"));
    } finally {
      setHostsLoading(false);
    }
  }

  async function connectHost(host: RemoteHostSummary): Promise<void> {
    const controls = runtime.remoteHosts;
    if (!controls) return;
    if (host.status === "connected" && host.runtimeStatus === "ready") {
      await loadWorkspaces(host.id);
      return;
    }

    setHosts((current) => current.map((item) => item.id === host.id
      ? { ...item, status: "connecting", error: undefined }
      : item));
    try {
      const connected = await controls.connect(host.id);
      setHosts((current) => current.map((item) => item.id === host.id ? connected : item));
      if (connected.hostKeyVerification) {
        onOpenSshSettings();
        return;
      }
      if (connected.status === "connected" && connected.runtimeStatus === "ready") {
        await loadWorkspaces(host.id);
      } else {
        onOpenSshSettings();
      }
    } catch (reason) {
      setHosts((current) => current.map((item) => item.id === host.id
        ? { ...item, status: "error", error: errorMessage(reason, "SSH 连接失败") }
        : item));
    }
  }

  async function loadWorkspaces(hostId: string): Promise<void> {
    const controls = runtime.remoteHosts;
    if (!controls) return;
    setWorkspaceStates((current) => ({ ...current, [hostId]: { status: "loading" } }));
    try {
      const workspaces = await controls.listWorkspaces(hostId);
      setWorkspaceStates((current) => ({ ...current, [hostId]: { status: "loaded", workspaces } }));
    } catch (reason) {
      setWorkspaceStates((current) => ({ ...current, [hostId]: { status: "error", message: errorMessage(reason, "无法加载远程目录") } }));
    }
  }

  function handleOpenChange(nextOpen: boolean): void {
    setOpen(nextOpen);
    if (nextOpen) void loadHosts();
  }

  function openCreateDialog(host: RemoteHostSummary): void {
    setWorkspaceName("");
    setCreateHost(host);
  }

  async function createWorkspace(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (creatingWorkspace) return;

    const name = workspaceName.trim();
    if (!name) {
      toast.error("请输入目录名");
      return;
    }
    if (name === "." || name === ".." || /[\\/\0-\x1f\x7f]/u.test(name) || new TextEncoder().encode(name).length > 255) {
      toast.error("请输入一个有效的目录名，不能包含路径分隔符，且不能超过 255 字节");
      return;
    }

    setCreatingWorkspace(true);
    try {
      if (openCloud) {
        await onOpenWorkspace(name);
        setOpenCloud(false);
      } else if (runtime.remoteHosts && createHost) {
        const workspace = await runtime.remoteHosts.createWorkspace(createHost.id, name);
        await onSelectRemoteWorkspace(createHost.id, workspace);
        setCreateHost(undefined);
      }
    } catch (reason) {
      toast.error(errorMessage(reason, "无法创建远程目录"));
    } finally {
      setCreatingWorkspace(false);
    }
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger
          render={
            <SidebarGroupAction
              type="button"
              className="top-4 right-3 w-4 opacity-0 transition-none peer-hover/project-label:opacity-100 hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 data-popup-open:bg-sidebar-accent [&>svg]:size-3"
              aria-label="添加项目"
              title="添加项目"
              disabled={!runtime.projects && !runtime.remoteHosts}
            />
          }
        >
          <Plus aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" animated={false} className="w-52 p-1 border-0 ring-0">
          {runtime.projects?.openWorkspace ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>官方云端环境</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => { setWorkspaceName(""); setOpenCloud(true); }} className="p-2">
                <FolderPlus aria-hidden="true" />
                <span>新建或打开工作区</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          ) : null}
          {runtime.projects?.choose ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>本机</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => void onAddLocalProject()} className="p-2">
                <Computer aria-hidden="true" />
                <span>此电脑</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          ) : null}

          {runtime.projects && runtime.remoteHosts ? (
            <div role="separator" aria-orientation="horizontal" className="settings-nav-divider-horizontal -mx-1 my-1" />
          ) : null}

          {runtime.remoteHosts ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>远程主机</DropdownMenuLabel>
              {hostsLoading && hosts.length === 0 ? (
                <DropdownMenuItem disabled className="px-2 py-1">
                  <LoaderCircle aria-hidden="true" />
                  <span>正在加载 SSH 主机…</span>
                </DropdownMenuItem>
              ) : hostsError ? (
                <>
                  <DropdownMenuItem disabled className="px-2 py-1 whitespace-normal text-xs text-muted-foreground">
                    {hostsError}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void loadHosts()} className="px-2 py-1">
                    <LoaderCircle aria-hidden="true" />
                    <span>重新加载</span>
                  </DropdownMenuItem>
                </>
              ) : hosts.length === 0 ? (
                <DropdownMenuItem onClick={onOpenSshSettings} className="px-2 py-1">
                  <Settings2 aria-hidden="true" />
                  <span>添加 SSH 主机…</span>
                </DropdownMenuItem>
              ) : (
                hosts.map((host) => {
                  const ready = host.status === "connected" && host.runtimeStatus === "ready";
                  const hostWorkspaces = workspaceStates[host.id];
                  return (
                    <DropdownMenuSub
                      key={host.id}
                      onOpenChange={(submenuOpen) => {
                        if (submenuOpen) void connectHost(host);
                      }}
                    >
                      <DropdownMenuSubTrigger openOnHover={false} className="h-8 gap-2 px-2 py-1">
                        <Server aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{host.label}</span>
                        <span className="text-xs font-normal text-muted-foreground">
                          {host.status === "connected" ? host.runtimeStatus === "ready" ? "已连接" : "环境未就绪" : host.status === "connecting" ? "连接中" : host.hostKeyVerification ? "待验证" : "未连接"}
                        </span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="w-52 p-1 border-0 ring-0" animated={false}>
                        <DropdownMenuGroup>
                          {ready ? <DropdownMenuLabel>工作目录</DropdownMenuLabel> : null}
                          {ready ? (
                            hostWorkspaces?.status === "loading" || !hostWorkspaces ? (
                              <div role="status" aria-label="正在加载工作目录" className="space-y-1 px-0 py-1">
                                <div className="flex items-center gap-2 rounded-md px-2 py-2">
                                  <Skeleton className="size-4 shrink-0" />
                                  <div className="min-w-0 flex-1 space-y-1.5">
                                    <Skeleton className="h-3 w-2/5" />
                                    <Skeleton className="h-2.5 w-4/5" />
                                  </div>
                                </div>
                              </div>
                            ) : hostWorkspaces.status === "error" ? (
                              <>
                                <DropdownMenuItem disabled className="px-2 py-1 whitespace-normal text-xs text-muted-foreground" title={hostWorkspaces.message}>
                                  无法加载远程目录
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => void loadWorkspaces(host.id)} className="px-2 py-1">
                                  <LoaderCircle aria-hidden="true" />
                                  <span>重新加载</span>
                                </DropdownMenuItem>
                              </>
                            ) : hostWorkspaces.workspaces.length > 0 ? (
                              hostWorkspaces.workspaces.map((workspace) => (
                                <DropdownMenuItem
                                  key={workspace.path}
                                  className="h-auto min-h-8 items-center gap-2 px-2 py-1"
                                  title={workspace.path}
                                  onClick={() => onSelectRemoteWorkspace(host.id, workspace)}
                                >
                                  <Folder aria-hidden="true" className="shrink-0 self-center" />
                                  <span className="min-w-0">
                                    <span className="block truncate">{workspace.name}</span>
                                    <span className="block truncate text-xs font-normal text-muted-foreground">{workspace.path}</span>
                                  </span>
                                </DropdownMenuItem>
                              ))
                            ) : (
                              <DropdownMenuItem disabled className="px-2 py-1 text-muted-foreground">还没有工作目录</DropdownMenuItem>
                            )
                          ) : (
                            <>
                              <DropdownMenuItem disabled className="px-2 py-1 whitespace-normal text-xs text-muted-foreground">
                                {host.hostKeyVerification || host.status === "unverified"
                                  ? "需要先确认 SSH 主机指纹"
                                  : host.status === "connecting"
                                    ? "正在连接 SSH 主机…"
                                    : host.runtimeStatus === "installing"
                                      ? "正在安装远程运行环境…"
                                      : host.runtimeStatus === "missing"
                                        ? "请先安装远程运行环境"
                                        : host.runtimeStatus === "error"
                                          ? host.error || "远程运行环境检查失败"
                                          : host.error || "连接主机后即可查看工作目录"}
                              </DropdownMenuItem>
                              {host.status === "error" ? (
                                <DropdownMenuItem onClick={() => void connectHost(host)} className="px-2 py-1">
                                  <RefreshCw aria-hidden="true" />
                                  <span>重试连接</span>
                                </DropdownMenuItem>
                              ) : null}
                              <DropdownMenuItem onClick={onOpenSshSettings} className="px-2 py-1">
                                <Settings2 aria-hidden="true" />
                                <span>打开 SSH 主机设置</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuGroup>
                        <div role="separator" aria-orientation="horizontal" className="settings-nav-divider-horizontal -mx-1 my-1" />
                        <DropdownMenuItem disabled={!ready} onClick={() => openCreateDialog(host)} className="px-2 py-1">
                          <FolderPlus aria-hidden="true" />
                          <span>新建目录</span>
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  );
                })
              )}
            </DropdownMenuGroup>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={Boolean(createHost) || openCloud}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !creatingWorkspace) { setCreateHost(undefined); setOpenCloud(false); }
        }}
      >
        <DialogContent
          contentMotion="none"
          className="corner-squircle rounded-[var(--dialog-radius)] [&_button]:rounded-[var(--radius)] bg-popover text-popover-foreground shadow-2xl ring-0 sm:max-w-md"
        >
          <form className="grid gap-4" onSubmit={(event) => void createWorkspace(event)}>
            <DialogHeader className="gap-1">
              <DialogTitle className="text-sm font-semibold">{openCloud ? "添加云端工作区" : "新建远程目录"}</DialogTitle>
              <DialogDescription>
                {openCloud ? "输入 /workspace 下的目录名。已有目录会直接打开，新目录会自动创建。" : "将在所选远程主机的工作目录下新建目录，并自动添加到项目列表。"}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <label htmlFor="remote-workspace-name" className="text-sm font-medium">目录名</label>
              <InputGroup>
                <InputGroupAddon className="h-full shrink-0 border-r px-3 text-muted-foreground">
                  <Folder aria-hidden="true" className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  id="remote-workspace-name"
                  autoFocus
                  required
                  maxLength={255}
                  value={workspaceName}
                  placeholder="my-project"
                  onChange={(event) => setWorkspaceName(event.target.value)}
                />
              </InputGroup>
            </div>
            <DialogFooter className="border-0 bg-transparent pt-0">
              <Button type="button" variant="outline" disabled={creatingWorkspace} onClick={() => { setCreateHost(undefined); setOpenCloud(false); }}>
                取消
              </Button>
              <Button type="submit" disabled={creatingWorkspace}>
                {creatingWorkspace ? "添加中…" : openCloud ? "添加" : "创建"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function errorMessage(reason: unknown, fallback: string): string {
  return userFacingError(reason, fallback);
}

