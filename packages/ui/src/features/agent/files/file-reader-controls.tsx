import { ChevronLeft, ChevronRight, Minus, MoveHorizontal, Plus, Scan } from "lucide-react";
import { useState } from "react";
import { TooltipTrigger } from "@/components/ui/tooltip";
import type { useDiagramViewport } from "../use-diagram-viewport";
import { FileAction } from "./file-panel-controls";

export function PageControls({ page, total, goTo }: { page: number; total: number; goTo: (page: number) => void }) {
  const [input, setInput] = useState<string>();
  function commit() {
    if (input && /^\d+$/.test(input.trim())) goTo(Math.max(1, Math.min(total, Number(input))));
    setInput(undefined);
  }
  return (
    <div role="group" aria-label="翻页" className="flex items-center gap-1">
      <FileAction icon={ChevronLeft} label="上一页" disabled={page === 1} onClick={() => goTo(page - 1)} />
      <input
        aria-label="跳转到页码"
        inputMode="numeric"
        className="corner-squircle h-6 w-10 rounded-md border bg-background px-1 text-center text-foreground outline-none focus:border-ring"
        value={input ?? String(page)}
        onChange={(event) => setInput(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") setInput(undefined);
        }}
      />
      <span>/ {total}</span>
      <FileAction icon={ChevronRight} label="下一页" disabled={page === total} onClick={() => goTo(page + 1)} />
    </div>
  );
}

export function ZoomControls({ view, ready, fitPage }: {
  view: ReturnType<typeof useDiagramViewport>;
  ready: boolean;
  fitPage?: boolean;
}) {
  return (
    <div role="group" aria-label="缩放" className="flex items-center gap-0.5">
      <FileAction icon={Minus} label="缩小" onClick={view.zoomOut} disabled={!ready || !view.canZoomOut} />
      <TooltipTrigger
        type="button"
        className="corner-squircle h-7 min-w-11 rounded-lg hover:bg-muted hover:text-foreground"
        payload="原始大小"
        aria-label="原始大小"
        onClick={view.actualSize}
        disabled={!ready}
      >
        {ready ? Math.round(view.scale * 100) + "%" : "—"}
      </TooltipTrigger>
      <FileAction icon={Plus} label="放大" onClick={view.zoomIn} disabled={!ready || !view.canZoomIn} />
      <FileAction icon={MoveHorizontal} label="适应宽度" onClick={view.fit} disabled={!ready} />
      {fitPage && <FileAction icon={Scan} label="适应整页" onClick={view.fitPage} disabled={!ready} />}
    </div>
  );
}
