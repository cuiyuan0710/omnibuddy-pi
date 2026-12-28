import { useLayoutEffect, useRef, useState } from "react";
import { Ellipsis, RotateCw, X } from "lucide-react";
import { useStore } from "zustand";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { createPromptUploads, PromptUpload } from "./prompt-uploads";
import { AttachmentPreview } from "./attachment-preview";

type Uploads = ReturnType<typeof createPromptUploads>;

function uploadBackground(...items: PromptUpload[]) {
  if (items.some(({ status }) => status === "failed")) {
    return { backgroundColor: "color-mix(in srgb, var(--destructive) 10%, transparent)" };
  }
  if (items.every(({ status }) => status === "ready")) return;
  const total = items.reduce((sum, item) => sum + item.file.size, 0);
  const written = items.reduce((sum, item) => sum + item.written, 0);
  const edge = (100 * written / total) + "%";
  return {
    backgroundColor: "color-mix(in srgb, var(--primary) 7%, transparent)",
    backgroundImage: `linear-gradient(to right, color-mix(in srgb, var(--primary) 14%, transparent) ${edge}, transparent ${edge})`,
  };
}

function Attachment({ item, uploads, inList }: { item: PromptUpload; uploads: Uploads; inList?: boolean }) {
  const { key, status, file, stored, written } = item;
  return (
    <>
      <AttachmentPreview file={stored ?? file} local={file} inList={inList} />
      {status === "uploading" && <span className="sr-only">上传中 {Math.floor(100 * written / file.size)}%</span>}
      {status === "queued" && <span className="sr-only">等待上传</span>}
      {status === "failed" && (
        <button type="button" aria-label={"重新上传 " + file.name} title="上传失败，点击重试" onClick={() => uploads.retry(key)}
          className="corner-squircle grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-destructive hover:bg-destructive/10">
          <RotateCw aria-hidden className="size-3.5" />
        </button>
      )}
      <button type="button" aria-label={"移除 " + file.name} onClick={() => uploads.remove(key)}
        className="corner-squircle grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
        <X aria-hidden className="size-3.5" />
      </button>
    </>
  );
}

export function PromptAttachments({ uploads }: { uploads: Uploads }) {
  const files = useStore(uploads.items);
  return files.length ? <AttachmentStrip files={files} uploads={uploads} /> : null;
}

function AttachmentStrip({ files, uploads }: { files: PromptUpload[]; uploads: Uploads }) {
  const anchor = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(0);
  const visibleCount = files.length - hidden;

  const keys = files.map((item) => item.key).join(",");
  useLayoutEffect(() => {
    const strip = row.current!;
    const trigger = more.current!;
    const chips = Array.from(strip.querySelectorAll<HTMLElement>("[data-attachment]"));
    function measure() {
      const gap = parseFloat(getComputedStyle(strip).columnGap);
      const available = strip.getBoundingClientRect().width;
      const widths = chips.map((chip) => chip.getBoundingClientRect().width);
      let total = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
      // Keep the trigger mounted while removing files from the open list.
      if (open || total > available) total += trigger.getBoundingClientRect().width + gap;
      let visible = widths.length;
      while (total > available && visible > 0) {
        visible--;
        total -= widths[visible] + gap;
      }
      setHidden(widths.length - visible);
    }
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [strip, trigger, ...chips]) observer.observe(element);
    return () => observer.disconnect();
  }, [keys, open]);

  return (
    <div ref={anchor} className="w-full min-w-0 px-4 pt-2">
      <div ref={row} className="relative flex h-8 items-center gap-1.5 overflow-clip text-sm">
        {files.map((file, index) => (
          <div
            key={file.key}
            style={uploadBackground(file)}
            data-attachment=""
            inert={index >= visibleCount}
            className={cn(
              "corner-squircle flex h-8 w-max shrink-0 items-center gap-1 rounded-lg border bg-foreground/3 p-[3px] hover:bg-foreground/5",
              files.length > 1 || open ? "max-w-[min(11rem,max(8rem,100%_-_2.5rem))]" : "max-w-[min(11rem,100%)]",
              index >= visibleCount && "invisible absolute top-0 left-0",
            )}
          >
            <Attachment item={file} uploads={uploads} />
          </div>
        ))}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            ref={more}
            style={hidden ? uploadBackground(...files.slice(visibleCount)) : undefined}
            type="button"
            aria-label={`查看全部 ${files.length} 个附件`}
            className={cn(
              "corner-squircle grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg border bg-foreground/3 text-muted-foreground tabular-nums hover:bg-foreground/10 hover:text-foreground data-popup-open:bg-foreground/10",
              !hidden && !open && "invisible absolute top-0 right-0",
            )}
          >
            {hidden ? "+" + hidden : <Ellipsis aria-hidden className="size-4" />}
          </PopoverTrigger>
          <PopoverContent
            anchor={anchor} side="top" align="start" sideOffset={8} initialFocus={title}
            className="corner-squircle w-[min(24rem,var(--anchor-width))] max-w-(--available-width) animate-none! gap-0 overflow-hidden rounded-2xl border border-foreground/10 bg-neutral-50 p-0 ring-0 dark:bg-popover"
          >
            <div className="mx-1 mt-1 flex h-9 shrink-0 items-center justify-between gap-2 pr-1 pl-2.5">
              <PopoverTitle ref={title} tabIndex={-1} className="outline-none">已添加 {files.length} 个附件</PopoverTitle>
              <button
                type="button" onClick={() => uploads.remove()}
                className="corner-squircle h-7 cursor-pointer rounded-lg px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >全部移除</button>
            </div>
            <ScrollArea
              viewportClassName="h-auto max-h-[min(45dvh,20rem,var(--available-height)_-_3rem)] overscroll-contain"
              contentProps={{ className: "px-1 pb-1", style: { minWidth: 0 } }}
            >
              {files.map((file) => (
                <div key={file.key} style={uploadBackground(file)} className="corner-squircle flex h-8 items-center gap-1.5 rounded-lg pr-2.5 pl-1.5 hover:bg-foreground/5 dark:hover:bg-foreground/10">
                  <Attachment item={file} inList uploads={uploads} />
                </div>
              ))}
            </ScrollArea>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
