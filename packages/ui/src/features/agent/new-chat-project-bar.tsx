import { FolderIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Input header showing the active cwd and opening the project folder picker. */
export function NewChatProjectBar({
  projectName,
  onChooseProject,
}: {
  projectName?: string;
  onChooseProject: () => void;
}) {
  const label = projectName ?? "选择项目";
  return (
    <header className="corner-squircle mx-6 -mb-4 rounded-t-[var(--prompt-header-radius)] bg-prompt-header px-2 pb-4">
      <div className="flex h-8 min-w-0 items-center">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={`当前工作目录：${label}`}
          onClick={onChooseProject}
          className="max-w-full gap-1.5 text-[13px] font-normal text-foreground transition-none hover:bg-input/50 dark:hover:bg-input/50 data-popup-open:bg-input/50"
        >
          <FolderIcon className="size-3.5" />
          <span className="flex h-full min-w-0 items-center leading-none">
            <span className="relative top-px truncate">{label}</span>
          </span>
        </Button>
      </div>
    </header>
  );
}
