import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { cn } from "@/lib/utils";

export function useParentWidth(panel: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const parent = panel.current!.parentElement!;
    const measure = () => setWidth(parent.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [panel]);
  return width;
}

type Drag = { pointerId: number; startX: number; startWidth: number; width: number; frame?: number };

export function PanelResizeHandle({ panel, edge, id, label, width, min, max, onResize }: {
  panel: RefObject<HTMLElement | null>;
  edge: "left" | "right";
  id: string;
  label: string;
  width: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
}) {
  const drag = useRef<Drag | null>(null);
  const direction = edge === "left" ? -1 : 1;
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const dragWidth = (active: Drag, x: number) => clamp(active.startWidth + direction * (x - active.startX));

  useLayoutEffect(() => () => {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    drag.current = null;
  }, []);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, width };
  }

  // Preview the size once per frame, and only commit it when the pointer is released.
  function resizeDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const next = dragWidth(active, event.clientX);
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
    const next = event.type === "pointerup" ? dragWidth(active, event.clientX) : width;
    panel.current!.style.width = `${next}px`;
    if (next !== width) onResize(next);
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={id}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} 像素`}
      className={cn(
        "absolute inset-y-0 z-10 w-px cursor-col-resize touch-none outline-none select-none after:absolute after:inset-y-0 after:-left-1 after:w-2 hover:bg-ring focus-visible:bg-ring active:bg-ring",
        edge === "left" ? "-left-px" : "right-0 bg-border/70",
      )}
      onPointerDown={startDrag}
      onPointerMove={resizeDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = clamp(width + direction * (event.key === "ArrowLeft" ? -16 : 16));
        if (next !== width) onResize(next);
      }}
    />
  );
}
