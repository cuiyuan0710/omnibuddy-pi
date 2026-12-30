import { useEffect, useState } from "react";
import { Folder, LoaderCircle } from "lucide-react";
import type { UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { PopoverContent } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";

interface ProjectPickerDialogProps {
  runtime: UiRuntime;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectProject: (project: WorkspaceProject) => Promise<boolean>;
}

export function ProjectPickerPopoverContent({ runtime, open, onOpenChange, onSelectProject }: ProjectPickerDialogProps) {
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [hostNames, setHostNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [showKeyboardHighlight, setShowKeyboardHighlight] = useState(false);
  const projectLocation = runtime.cloud ? "云端" : "本机";

  useEffect(() => {
    if (!open || !runtime.projects) return;
    let active = true;
    setLoading(true);
    void (async () => {
      try {
        const items = await runtime.projects!.list();
        const remoteHosts = runtime.remoteHosts && items.some((project) => project.hostId)
          ? await runtime.remoteHosts.list().catch(() => [])
          : [];
        if (!active) return;
        setProjects(items);
        setHostNames(Object.fromEntries(remoteHosts.map((host) => [host.id, host.label])));
      } catch (reason) {
        if (active) toast.error(reason instanceof Error ? reason.message : "无法加载项目列表");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [open, runtime.projects, runtime.remoteHosts]);

  useEffect(() => {
    setShowKeyboardHighlight(false);
  }, [open]);

  async function selectProject(project: WorkspaceProject): Promise<void> {
    try {
      const closePopover = await onSelectProject(project);
      if (closePopover) onOpenChange(false);
    } catch {
      toast.error("无法连接远程项目", {
        description: "远程服务器未连接，请检查 SSH 主机设置后重试。",
      });
    }
  }

  const localProjects = projects.filter((project) => !project.hostId);
  const remoteProjects = projects.filter((project) => project.hostId);
  const itemClassName = "corner-squircle gap-1.5 rounded-xl px-1.5 py-1 text-foreground/80 hover:bg-accent hover:text-accent-foreground data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[selected=true]:*:[svg]:text-accent-foreground";

  return (
    <PopoverContent
      side="top"
      align="start"
      sideOffset={8}
      aria-label="选择项目"
      className="corner-squircle relative isolate w-[min(16rem,calc(100vw-2rem))] overflow-hidden rounded-[var(--dialog-radius)] border-t border-foreground/5 bg-popover p-0 text-popover-foreground shadow-[0_12px_32px_-14px_rgb(0_0_0_/_0.24)] ring-0 dark:border-white/15"
    >
      <Command
        className="h-auto max-h-[min(32vh,14rem)] rounded-lg! bg-transparent p-0"
        onKeyDown={(event) => {
          const isNavigationKey = ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
            || (event.ctrlKey && ["n", "j", "p", "k"].includes(event.key));
          if (isNavigationKey && !event.nativeEvent.isComposing) setShowKeyboardHighlight(true);
        }}
      >
        <CommandInput
          placeholder="搜索项目名称、目录或主机"
          wrapperClassName="m-0 h-8! gap-2 rounded-none! border-0! bg-transparent! px-2 pt-2 shadow-none! dark:bg-transparent!"
          onValueChange={(value) => setShowKeyboardHighlight(Boolean(value))}
        />
        <CommandList
          className="max-h-[min(28vh,12rem)] p-1.5"
          onPointerMove={() => setShowKeyboardHighlight(false)}
        >
          {loading ? (
            <div role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />正在加载项目
            </div>
          ) : (
            <>
              <CommandEmpty>
                {projects.length === 0 ? "还没有已保存的项目；可点击左侧项目旁的 + 添加。" : "没有匹配的项目。"}
              </CommandEmpty>
              {localProjects.length > 0 ? (
                <CommandGroup heading={`${projectLocation}项目`} className="p-0 **:[[cmdk-group-heading]]:px-1.5">
                  {localProjects.map((project) => (
                    <Tooltip key={project.id}>
                      <TooltipTrigger
                        render={
                          <CommandItem
                            value={`${project.name} ${project.path} ${projectLocation}`}
                            showIndicator={false}
                            highlightSelected={showKeyboardHighlight}
                            className={itemClassName}
                            onSelect={() => void selectProject(project)}
                          />
                        }
                      >
                        <Folder aria-hidden="true" className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      </TooltipTrigger>
                      <TooltipContent side="right">{project.path}</TooltipContent>
                    </Tooltip>
                  ))}
                </CommandGroup>
              ) : null}
              {remoteProjects.length > 0 ? (
                <CommandGroup heading="远程项目" className={`${localProjects.length > 0 ? "mt-2" : ""} p-0 **:[[cmdk-group-heading]]:px-1.5`}>
                  {remoteProjects.map((project) => {
                    const hostName = project.hostId ? hostNames[project.hostId] : undefined;
                    return (
                      <Tooltip key={project.id}>
                        <TooltipTrigger
                          render={
                            <CommandItem
                              value={`${project.name} ${project.path} ${hostName ?? "远程主机"}`}
                              showIndicator={false}
                              highlightSelected={showKeyboardHighlight}
                              className={itemClassName}
                              onSelect={() => void selectProject(project)}
                            />
                          }
                        >
                          <Folder aria-hidden="true" className="size-4 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{project.name}</span>
                          <span className="max-w-[58%] truncate text-right text-xs text-muted-foreground">{hostName ?? "远程主机"}</span>
                        </TooltipTrigger>
                        <TooltipContent side="right">{project.path}</TooltipContent>
                      </Tooltip>
                    );
                  })}
                </CommandGroup>
              ) : null}
            </>
          )}
        </CommandList>
      </Command>
    </PopoverContent>
  );
}
