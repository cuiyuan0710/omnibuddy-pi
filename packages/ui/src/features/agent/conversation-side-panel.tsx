import { useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PanelResizeHandle, useParentWidth } from "./panel-resize-handle";

const MIN_CHAT_WIDTH = 560;
const MIN_PANEL_WIDTH = 240;

export function ConversationSidePanel({ id, width, onResize, children }: {
  id: string;
  width: number;
  onResize: (width: number) => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const workspaceWidth = useParentWidth(panel);
  const docked = workspaceWidth >= MIN_CHAT_WIDTH + MIN_PANEL_WIDTH;
  const max = Math.max(0, workspaceWidth - (docked ? MIN_CHAT_WIDTH : 24));
  const min = Math.min(MIN_PANEL_WIDTH, max);
  const actualWidth = Math.max(min, Math.min(max, Math.round(width)));

  return (
    <aside
      ref={panel}
      id={id}
      aria-label="文件面板"
      className={cn(
        "z-10 flex min-h-0 min-w-0 flex-col border-l border-l-sidebar-border bg-background",
        docked ? "relative col-start-2 row-start-1 row-span-2" : "absolute top-11 right-0 bottom-0 shadow-lg",
      )}
      style={{ width: actualWidth }}
    >
      <PanelResizeHandle
        panel={panel}
        edge="left"
        id={id}
        label="调整文件面板宽度"
        min={min}
        max={max}
        width={actualWidth}
        onResize={onResize}
      />
      {children}
    </aside>
  );
}
