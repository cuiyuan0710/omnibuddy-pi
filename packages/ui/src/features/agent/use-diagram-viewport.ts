import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

const PADDING = 16;
const MAX_ZOOM = 5;

export function useDiagramViewport(image: HTMLImageElement | undefined, fullscreen: boolean) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | "auto" | "fit">(fullscreen ? "fit" : "auto");
  const drag = useRef({ x: 0, y: 0 });
  const anchor = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const width = image?.naturalWidth ?? 0;
  const height = image?.naturalHeight ?? 0;

  useLayoutEffect(() => {
    if (!viewport) return;
    const measure = () => {
      if (viewport.clientWidth && viewport.clientHeight) {
        setSize({ width: viewport.clientWidth - 2 * PADDING, height: viewport.clientHeight - 2 * PADDING });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport]);

  const fit = width && height && size.width && size.height
    ? Math.min(size.width / width, size.height / height, fullscreen ? MAX_ZOOM : 1)
    : 1;
  // Keep wide diagrams legible until the user explicitly asks to see the whole chart.
  const scale = typeof zoom === "number" ? zoom : zoom === "fit" ? fit : Math.max(0.8, fit);
  const minZoom = Math.min(0.1, fit);
  const canDrag = width * scale > size.width + 1 || height * scale > size.height + 1;

  function zoomTo(next: number, event?: WheelEvent) {
    if (!viewport) return;
    const target = Math.min(MAX_ZOOM, Math.max(minZoom, next));
    if (target === scale) return;
    const rect = viewport.getBoundingClientRect();
    const x = event ? event.clientX - rect.left - PADDING : size.width / 2;
    const y = event ? event.clientY - rect.top - PADDING : size.height / 2;
    anchor.current = {
      x, y,
      left: (viewport.scrollLeft + x - Math.max(0, size.width - width * scale) / 2) / scale,
      top: (viewport.scrollTop + y - Math.max(0, size.height - height * scale) / 2) / scale,
    };
    setZoom(target);
  }

  // Scroll after layout so the point under the cursor stays in place as the image resizes.
  useLayoutEffect(() => {
    if (!viewport || !anchor.current) return;
    const { x, y, left, top } = anchor.current;
    viewport.scrollLeft = left * scale - x;
    viewport.scrollTop = top * scale - y;
    anchor.current = null;
  }, [viewport, scale]);

  const wheel = useEffectEvent((event: WheelEvent) => {
    if (!fullscreen && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomTo(scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1), event);
  });
  useEffect(() => {
    if (!viewport) return;
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => viewport.removeEventListener("wheel", wheel);
  }, [viewport]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!viewport || !canDrag || event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!viewport || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    viewport.scrollLeft = drag.current.x - event.clientX;
    viewport.scrollTop = drag.current.y - event.clientY;
  }

  return {
    setViewport, scale, canDrag, onPointerDown, onPointerMove, padding: PADDING,
    canZoomIn: scale < MAX_ZOOM, canZoomOut: scale > minZoom,
    zoomIn: () => zoomTo(scale * 1.25), zoomOut: () => zoomTo(scale / 1.25),
    actualSize: () => zoomTo(1), fit: () => setZoom("fit"),
  };
}
