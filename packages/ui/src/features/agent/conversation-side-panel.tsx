import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { cn } from "@/lib/utils";

const MIN_CHAT_WIDTH = 560;
const MIN_PANEL_WIDTH = 240;

type Drag = { pointerId: number; origin: number; width: number; frame?: number };

export function ConversationSidePanel({ id, width, onResize }: {
  id: string;
  width: number;
  onResize: (width: number) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<Drag | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);

  useLayoutEffect(() => {
    const workspace = panel.current!.parentElement!;
    const measure = () => setWorkspaceWidth(workspace.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => {
      observer.disconnect();
      if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    };
  }, []);

  const docked = workspaceWidth >= MIN_CHAT_WIDTH + MIN_PANEL_WIDTH;
  const max = Math.max(0, workspaceWidth - (docked ? MIN_CHAT_WIDTH : 24));
  const min = Math.min(MIN_PANEL_WIDTH, max);
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const actualWidth = clamp(width);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, origin: event.clientX + actualWidth, width: actualWidth };
  }

  // Resize the grid column once per frame. React only needs the committed width.
  function resizeDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const next = clamp(active.origin - event.clientX);
    if (next === active.width) return;
    active.width = next;
    if (active.frame !== undefined) return;
    active.frame = requestAnimationFrame(() => {
      active.frame = undefined;
      panel.current!.style.width = `${active.width}px`;
    });
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.frame !== undefined) cancelAnimationFrame(active.frame);
    drag.current = null;
    const next = event.type === "pointerup" ? clamp(active.origin - event.clientX) : actualWidth;
    panel.current!.style.width = `${next}px`;
    if (next !== actualWidth) onResize(next);
  }

  return (
    <aside
      ref={panel}
      id={id}
      aria-label="右侧标签页"
      className={cn(
        "z-10 border-l border-l-sidebar-border bg-background has-[:focus-visible]:border-l-ring",
        docked ? "relative col-start-2 row-start-2" : "absolute top-11 right-0 bottom-0 shadow-lg",
      )}
      style={{ width: actualWidth }}
    >
      <div
        role="separator"
        tabIndex={0}
        aria-label="调整右侧标签页宽度"
        aria-controls={id}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={actualWidth}
        aria-valuetext={`${actualWidth} 像素`}
        className="absolute inset-y-0 -left-1 w-2 cursor-col-resize touch-none outline-none select-none"
        onPointerDown={startDrag}
        onPointerMove={resizeDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          onResize(clamp(actualWidth + (event.key === "ArrowLeft" ? 16 : -16)));
        }}
      />
    </aside>
  );
}
