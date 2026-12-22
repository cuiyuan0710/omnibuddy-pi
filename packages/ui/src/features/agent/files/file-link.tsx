import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { selectFile, type FilePanelStore } from "./file-panel-state";
import type { FileReference } from "./file-reference";

export function FileLink({ store, target, reference, children }: {
  store: FilePanelStore;
  target: FileReference;
  reference: string;
  children?: ReactNode;
}) {
  return (
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        type="button"
        data-file-reference=""
        className="inline max-w-full cursor-pointer text-left align-baseline wrap-anywhere text-blue-600 underline underline-offset-3 select-text dark:text-blue-400 [&_code]:text-inherit"
        onClick={() => selectFile(store, target)}
      >
        {children || reference}
      </TooltipTrigger>
      <TooltipContent className="corner-squircle animate-none! wrap-anywhere">{reference}</TooltipContent>
    </Tooltip>
  );
}
