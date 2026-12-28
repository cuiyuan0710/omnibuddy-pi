import { Folder } from "lucide-react";
import { AppIcon } from "@/components/app/app-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FileTypeIcon } from "./files/file-type-icon";
import type { PromptTag } from "./prompt-document";

export function PromptTagLabel({ label, tooltip, kind }: Omit<PromptTag, "value">) {
  return (
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        render={<span />}
        className="corner-squircle inline-flex max-w-full cursor-default items-center gap-1 rounded-lg bg-foreground/7 px-1.5 align-baseline leading-[1.5] font-medium hover:bg-foreground/12 dark:bg-foreground/12 dark:hover:bg-foreground/18"
      >
        {kind === "directory" && <AppIcon icon={Folder} className="text-muted-foreground" aria-hidden />}
        {kind === "file" && <FileTypeIcon name={label} />}
        <span className="min-w-0 self-baseline truncate">{label}</span>
      </TooltipTrigger>
      <TooltipContent className="corner-squircle max-w-[min(90vw,32rem)] animate-none! whitespace-pre-wrap wrap-anywhere">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
