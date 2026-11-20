import { useState } from "react";
import type { UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import { FolderIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { ProjectPickerPopoverContent } from "./project-picker-popover";

/** Input header showing the active cwd and opening the saved-project picker. */
export function NewChatProjectBar({
  projectName,
  runtime,
  onSelectProject,
  remote,
  onChooseRemoteHost,
}: {
  projectName?: string;
  runtime: UiRuntime;
  onSelectProject: (project: WorkspaceProject) => Promise<boolean>;
  remote?: boolean;
  onChooseRemoteHost?: () => void;
}) {
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const label = projectName ?? "选择项目";
  return (
    <header className="corner-squircle mx-6 -mb-4 rounded-t-[var(--prompt-header-radius)] bg-prompt-header px-2 pb-4">
      <div className="flex h-8 min-w-0 items-center justify-between gap-2">
        <Popover open={projectPickerOpen} onOpenChange={setProjectPickerOpen} modal={false}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={`当前工作目录：${remote ? "远程 · " : ""}${label}`}
                className="max-w-full gap-1.5 text-[13px] font-normal text-foreground transition-none hover:bg-input/50 dark:hover:bg-input/50 data-popup-open:bg-input/50"
              />
            }
          >
            <FolderIcon className="size-3.5" />
            <span className="flex h-full min-w-0 items-center leading-none">
              <span className="relative top-px truncate">{label}</span>
            </span>
          </PopoverTrigger>
          <ProjectPickerPopoverContent
            runtime={runtime}
            open={projectPickerOpen}
            onOpenChange={setProjectPickerOpen}
            onSelectProject={onSelectProject}
          />
        </Popover>
        {onChooseRemoteHost && remote && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onChooseRemoteHost}
            className="shrink-0 text-[12px] font-normal text-muted-foreground transition-none hover:bg-input/50 hover:text-foreground"
          >
            SSH 主机设置
          </Button>
        )}
      </div>
    </header>
  );
}
