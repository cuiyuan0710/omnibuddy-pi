import type { LucideIcon } from "lucide-react";
import type { ShortcutId } from "@omnibuddy/contracts";
import { isValidElement, useLayoutEffect, useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";
import { AppIcon } from "@/components/app/app-icon";
import { ShortcutKeys } from "@/components/app/shortcut-keys";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShortcuts } from "@/hooks/use-shortcut";
import { errorMessage } from "@/lib/user-facing-error";
import { refreshFiles, type FilePanelStore, type FileScrollPosition } from "./file-panel-state";

export function FilePreviewStatus({ children }: { children: ReactNode }) {
  return <p role="status" className="m-auto px-4 text-center text-xs text-muted-foreground tabular-nums">{children}</p>;
}

export function DocumentLoading({ label, progress }: { label: string; progress?: number }) {
  return (
    <FilePreviewStatus>
      {progress !== undefined && progress < 100 ? "正在读取 " + label + "… " + progress + "%" : "正在加载 " + label + "…"}
    </FilePreviewStatus>
  );
}

export function fileReadError(store: FilePanelStore | undefined, title: string, fallback: string, reason?: unknown) {
  const message = errorMessage(reason);
  const id = toast.error(title, {
    description: /^[\u3400-\u9fff]/u.test(message) ? message : fallback,
    action: store ? { label: "重试", onClick: () => refreshFiles(store) } : undefined,
  });
  return () => { toast.dismiss(id); };
}

// Share one popup across the file controls, including large directory listings.
export function FileTooltips({ children, disabled, side }: {
  children: ReactNode;
  disabled?: boolean;
  side?: "top" | "bottom";
}) {
  return (
    <Tooltip disabled={disabled} disableHoverablePopup>
      {({ payload }) => (
        <>
          {children}
          {(typeof payload === "string" || isValidElement(payload)) && (
            <TooltipContent side={side} className="corner-squircle animate-none! wrap-anywhere">{payload}</TooltipContent>
          )}
        </>
      )}
    </Tooltip>
  );
}

export function FileAction({ label, icon, shortcut, pressed, disabled, onClick, ...aria }: {
  label: string;
  icon: LucideIcon | ReactElement;
  shortcut?: ShortcutId;
  pressed?: boolean;
  disabled?: boolean;
  "aria-busy"?: boolean;
  "aria-haspopup"?: "dialog";
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
  onClick: () => void;
}) {
  const shortcuts = useShortcuts();
  return (
    <TooltipTrigger
      render={<Button type="button" variant="ghost" size="icon-sm" disabled={disabled} />}
      className="corner-squircle rounded-lg text-muted-foreground transition-none aria-pressed:bg-muted aria-pressed:text-foreground"
      payload={shortcut ? <>{label}<ShortcutKeys action={shortcut} /></> : label}
      aria-label={label}
      aria-keyshortcuts={shortcut && shortcuts[shortcut].keys.join("+")}
      aria-pressed={pressed}
      disabled={disabled}
      {...aria}
      onClick={onClick}
    >
      {isValidElement(icon) ? icon : <AppIcon icon={icon} aria-hidden />}
    </TooltipTrigger>
  );
}

function findHeading(content: HTMLElement, heading: string) {
  const target = heading.toLowerCase();
  const seen = new Map<string, number>();
  for (const node of content.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    const text = node.textContent?.trim().toLowerCase() ?? "";
    const slug = text.replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, "").replace(/\s/g, "-");
    const index = seen.get(slug) ?? 0;
    if (text === target || (index ? slug + "-" + index : slug) === target) return node;
    seen.set(slug, index + 1);
  }
}

export function FileScrollArea({ position, viewportRef, unwrapped, children }: {
  position: FileScrollPosition;
  viewportRef?: RefObject<HTMLDivElement | null>;
  unwrapped?: boolean;
  children: ReactNode;
}) {
  const ownViewport = useRef<HTMLDivElement>(null);
  const viewport = viewportRef ?? ownViewport;
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = viewport.current!;
    const { top, left } = position;
    let restoredTop = -1;
    let restoredLeft = -1;
    const observer = new ResizeObserver(restore);
    function stop() {
      observer.disconnect();
    }
    function restore() {
      if (!element.clientHeight) return;
      if (position.reveal) {
        const row = typeof position.reveal === "object"
          ? findHeading(element, position.reveal.heading)
          : element.querySelector("[data-file-line]");
        const offset = row ? row.getBoundingClientRect().top - element.getBoundingClientRect().top : 0;
        element.scrollTop = row ? element.scrollTop + offset - element.clientHeight / 3 : 0;
        element.scrollLeft = 0;
        position.top = element.scrollTop;
        position.left = 0;
        position.reveal = undefined;
        stop();
        return;
      }
      element.scrollTop = top;
      element.scrollLeft = left;
      restoredTop = element.scrollTop;
      restoredLeft = element.scrollLeft;
      if (restoredTop >= top - 1 && restoredLeft >= left - 1) stop();
    }
    function save() {
      if (!element.clientHeight || (element.scrollTop === restoredTop && element.scrollLeft === restoredLeft)) return;
      stop();
      position.reveal = undefined;
      restoredTop = restoredLeft = -1;
      position.top = element.scrollTop;
      position.left = element.scrollLeft;
    }
    // A newly rendered document can grow without resizing the viewport.
    observer.observe(element);
    observer.observe(content.current!);
    restore();
    element.addEventListener("scroll", save);
    return () => {
      stop();
      element.removeEventListener("scroll", save);
    };
  }, [position, viewport]);

  return (
    <ScrollArea
      horizontal
      className="min-h-0 min-w-0 flex-1"
      viewportRef={viewport}
      viewportClassName="overscroll-contain"
      contentProps={{ ref: content, style: { minWidth: unwrapped ? "max-content" : 0 } }}
    >
      {children}
    </ScrollArea>
  );
}
