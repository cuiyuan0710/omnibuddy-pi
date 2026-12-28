import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useLocalShortcut } from "@/hooks/use-shortcut";

export const tabFade = "min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%-var(--tab-fade-offset,0px)-0.5rem),transparent_calc(100%-var(--tab-fade-offset,0px)))]";

/** Shared overflow and keyboard navigation for conversation, file and sheet tabs. */
export function useTabStrip(
  tabs: readonly unknown[],
  activeId: string | number,
  select: (index: number) => void,
  revealKey: unknown = tabs,
) {
  const strip = useRef<HTMLDivElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const matchShortcut = useLocalShortcut("tabs");

  useLayoutEffect(() => {
    const element = strip.current!;
    const reveal = () => activeButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || event.deltaX || element.scrollWidth <= element.clientWidth) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    }
    element.addEventListener("wheel", scroll, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", scroll);
    };
  }, [tabs.length, activeId, revealKey]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number, close?: () => void) {
    const action = matchShortcut(event);
    if (action === "tab.close" && close) {
      event.preventDefault();
      close();
      return;
    }
    const next = action === "tab.first" ? 0
      : action === "tab.last" ? tabs.length - 1
      : action === "tab.previous" ? (index + tabs.length - 1) % tabs.length
      : action === "tab.next" ? (index + 1) % tabs.length
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    select(next);
    strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return { strip, activeButton, navigate };
}
