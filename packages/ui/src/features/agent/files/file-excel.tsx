import type { Workbook, WorkbookSheets } from "@omnibuddy/office-preview/excel";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { DocumentLoading, FilePreviewStatus, FileTooltips } from "./file-panel-controls";
import type { FileScrollPosition } from "./file-panel-state";
import { tabFade, useTabStrip } from "@/hooks/use-tab-strip";

export function FileExcel({ source, position, onError }: {
  source: Workbook;
  position: FileScrollPosition;
  onError: (error: unknown) => void;
}) {
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<ReturnType<Workbook["mount"]> | null>(null);
  const [sheets, setSheets] = useState<WorkbookSheets>();

  useLayoutEffect(() => {
    try {
      const instance = source.mount(container.current!, {
        initialSheet: position.sheet,
        onSheets(next) {
          position.sheet = next.names[next.active];
          setSheets(next);
        },
        onError,
      });
      viewer.current = instance;
      return () => {
        viewer.current = null;
        instance.destroy();
      };
    } catch (error) {
      onError(error);
    }
  }, [source, position, onError]);

  const ready = !!sheets?.names.length;
  const multiple = sheets && sheets.names.length > 1;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {!ready && (
        <div className="absolute inset-0 flex">
          {sheets ? <FilePreviewStatus>没有可显示的工作表</FilePreviewStatus> : <DocumentLoading label="Excel" />}
        </div>
      )}
      {multiple && <SheetTabs {...sheets} panelId={panelId} select={(index) => viewer.current?.selectSheet(index)} />}
      {/* Keep the viewport measurable while the workbook initializes its canvases. */}
      <div ref={container} id={panelId} role={multiple ? "tabpanel" : "group"}
        aria-label={sheets?.names[sheets.active] ?? "Excel 工作簿"}
        className={cn("file-excel min-h-0 min-w-0 flex-1 overflow-hidden bg-white text-black [color-scheme:light]", !ready && "invisible")} />
    </div>
  );
}

function SheetTabs({ names, active, panelId, select }: WorkbookSheets & { panelId: string; select: (index: number) => void }) {
  const { strip, activeButton, navigate } = useTabStrip(names, active, select);
  return (
    <ScrollArea horizontal viewportRef={strip} viewportClassName="overscroll-x-contain"
      className="h-10 min-w-0 shrink-0 border-b bg-background *:data-[orientation=horizontal]:h-1.5!"
      contentProps={{ role: "tablist", "aria-label": "工作表", className: "flex h-full w-max items-center gap-1 px-2" }}>
      <FileTooltips side="bottom">
        {names.map((name, index) => (
          <TooltipTrigger key={name} ref={active === index ? activeButton : undefined}
            type="button" role="tab" aria-controls={panelId} aria-selected={active === index}
            tabIndex={active === index ? 0 : -1} payload={name}
            onClick={() => select(index)} onKeyDown={(event) => navigate(event, index)}
            className="corner-squircle flex h-7 max-w-48 shrink-0 items-center rounded-lg pl-2 text-xs text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:inset-ring focus-visible:inset-ring-ring aria-selected:bg-muted aria-selected:font-medium aria-selected:text-foreground">
            <span className={cn(tabFade, "pr-2")}>{name}</span>
          </TooltipTrigger>
        ))}
      </FileTooltips>
    </ScrollArea>
  );
}
