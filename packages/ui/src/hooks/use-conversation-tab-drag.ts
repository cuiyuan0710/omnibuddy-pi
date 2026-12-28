import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";

interface Slot {
  element: HTMLElement;
  id: string;
  left: number;
  right: number;
}

interface Drag {
  pointerId: number;
  startX: number;
  x: number;
  startScroll: number;
  lastTime: number;
  slots: Slot[];
  source: Slot;
  target: Slot;
  frame?: number;
}

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));

// Move the real tab under the pointer. Its neighbors slide into the gap without
// changing DOM order, so crossing several tabs doesn't interrupt pointer capture.
function preview(drag: Drag, strip: HTMLElement, bounds = strip.getBoundingClientRect()) {
  const { slots, source } = drag;
  const first = slots[0];
  const last = slots[slots.length - 1];
  const offset = clamp(drag.x - drag.startX, Math.min(0, bounds.left - source.left), Math.max(0, bounds.right - source.right));
  const delta = clamp(offset + strip.scrollLeft - drag.startScroll,
    first.left - source.left, last.right - source.right);
  source.element.style.transform = `translateX(${delta}px)`;

  const movingRight = delta > 0;
  const edge = (movingRight ? source.right : source.left) + delta;
  const target = movingRight
    ? slots.findLast((slot) => edge >= (slot.left + slot.right) / 2)
    : slots.find((slot) => edge <= (slot.left + slot.right) / 2);
  if (!target || target === drag.target) return;
  drag.target = target;
  const gap = slots[1].left - first.right;
  const shift = (source.right - source.left + gap) * (movingRight ? -1 : 1);
  for (const slot of slots) {
    if (slot === source) continue;
    const between = movingRight
      ? slot.left > source.left && slot.left <= target.left
      : slot.left < source.left && slot.left >= target.left;
    slot.element.style.transform = between ? `translateX(${shift}px)` : "";
  }
}

export function useConversationTabDrag(
  strip: RefObject<HTMLDivElement | null>,
  onMove: (id: string, targetId: string) => void,
) {
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);
  const [draggingId, setDraggingId] = useState<string>();
  const drop = useRef<{ element: HTMLElement; left: number }[]>([]);

  // A remote session can disappear while the pointer is captured by its tab.
  useLayoutEffect(() => {
    const current = drag.current;
    if (current?.slots.some(({ element }) => !element.isConnected)) finish();
  });

  // Finish the remaining distance after React has placed the tabs in their new slots.
  useLayoutEffect(() => {
    if (!drop.current.length) return;
    const positions = drop.current;
    drop.current = [];
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const { element, left } of positions) {
      const distance = left - element.getBoundingClientRect().left;
      if (Math.abs(distance) < 1) continue;
      element.animate([{ transform: `translateX(${distance}px)` }, { transform: "none" }],
        { duration: 150, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    }
  }, [draggingId]);

  useLayoutEffect(() => () => {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    drag.current = null;
  }, []);

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    moved.current = false;
    const row = strip.current!;
    const tab = event.currentTarget.parentElement!;
    const elements = row.querySelectorAll<HTMLElement>(`:scope > [data-tab-id][data-pinned="${tab.dataset.pinned}"]`);
    if (elements.length < 2) return;
    for (const element of elements) {
      for (const animation of element.getAnimations()) animation.cancel();
    }
    const slots = Array.from(elements, (element) => {
      const { left, right } = element.getBoundingClientRect();
      return { element, left, right, id: element.dataset.tabId! };
    });
    const source = slots.find((slot) => slot.element === tab)!;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId, startX: event.clientX, x: event.clientX,
      startScroll: row.scrollLeft, lastTime: 0, slots, source, target: source,
    };
  }

  function frame(time: number) {
    const current = drag.current;
    const row = strip.current;
    if (!current || !row) return;
    current.frame = undefined;
    const bounds = row.getBoundingClientRect();
    const { left, right } = bounds;
    const { x, slots, startScroll } = current;
    const zone = Math.min(40, row.clientWidth / 4);
    const speed = clamp((x - right + zone) / zone, 0, 1) - clamp((left + zone - x) / zone, 0, 1);
    const step = speed * Math.min(24, time - current.lastTime) * 0.85;
    current.lastTime = time;
    const before = row.scrollLeft;
    if (speed) {
      const min = Math.max(0, slots[0].left - left + startScroll);
      const max = Math.min(row.scrollWidth - row.clientWidth, slots[slots.length - 1].right - right + startScroll);
      if (step < 0 && before > min) row.scrollLeft = Math.max(min, before + step);
      if (step > 0 && before < max) row.scrollLeft = Math.min(max, before + step);
    }
    preview(current, row, bounds);
    if (before !== row.scrollLeft) current.frame = requestAnimationFrame(frame);
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    current.x = event.clientX;
    if (!moved.current) {
      if (Math.abs(current.x - current.startX) < (event.pointerType === "touch" ? 10 : 4)) return;
      moved.current = true;
      setDraggingId(current.source.id);
    }
    if (current.frame === undefined) current.frame = requestAnimationFrame(frame);
  }

  function finish(event?: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || (event && event.pointerId !== current.pointerId)) return;
    drag.current = null;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    if (!moved.current) return;
    const commit = event?.type === "pointerup";
    if (commit) {
      current.x = event.clientX;
      preview(current, strip.current!);
    }
    drop.current = current.slots.filter(({ element }) => element.isConnected)
      .map(({ element }) => ({ element, left: element.getBoundingClientRect().left }));
    for (const { element } of current.slots) element.style.transform = "";
    setDraggingId(undefined);
    if (commit && current.source !== current.target) onMove(current.source.id, current.target.id);
  }

  function onClickCapture(event: MouseEvent<HTMLButtonElement>) {
    if (moved.current && event.detail) event.stopPropagation();
  }

  return {
    draggingId,
    handlers: { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish, onClickCapture },
  };
}
