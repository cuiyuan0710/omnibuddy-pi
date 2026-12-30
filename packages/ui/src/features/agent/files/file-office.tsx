import type { Workbook } from "@omnibuddy/office-preview/excel";
import type { Presentation } from "@omnibuddy/office-preview/powerpoint";
import type { WordDocument } from "@omnibuddy/office-preview/word";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { useDiagramViewport } from "../use-diagram-viewport";
import { readOfficeDocument, type OfficePreview, type DocumentReaderProps } from "./file-document-source";
import { FileExcel } from "./file-excel";
import { DocumentLoading, fileReadError } from "./file-panel-controls";
import type { FileScrollPosition } from "./file-panel-state";
import { PageControls, ZoomControls } from "./file-reader-controls";

const labels = { doc: "Word", docx: "Word", pptx: "PowerPoint", xls: "Excel", xlsx: "Excel", xlsm: "Excel" };

export default function FileOffice({ preview, position, path, read, store }: DocumentReaderProps & { preview: OfficePreview }) {
  const [document, setDocument] = useState<WordDocument | Presentation | Workbook>();
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState<unknown>();
  const label = labels[preview.format];

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const source = readOfficeDocument(preview, read, signal, setProgress);
      if (preview.format === "pptx") {
        const [data, { openPresentation }] = await Promise.all([source, import("@omnibuddy/office-preview/powerpoint")]);
        signal.throwIfAborted();
        return openPresentation(data, signal);
      }
      if (preview.format === "xlsx" || preview.format === "xlsm" || preview.format === "xls") {
        const [data, { openWorkbook }] = await Promise.all([source, import("@omnibuddy/office-preview/excel")]);
        signal.throwIfAborted();
        return openWorkbook(data, path);
      }
      const [data, { openWord }] = await Promise.all([source, import("@omnibuddy/office-preview/word")]);
      signal.throwIfAborted();
      return openWord(data, preview.format, signal);
    }
    void load().then((result) => {
      if (!signal.aborted) setDocument(result);
    }).catch((reason) => {
      if (signal.aborted) return;
      controller.abort();
      setError(reason || new Error("文件格式无效"));
    });
    return () => controller.abort();
  }, [read, path, preview]);

  useEffect(() => {
    if (error) return fileReadError(store, "无法预览 " + label, path, error);
  }, [error, label, path, store]);

  if (error) return null;
  if (!document) return <DocumentLoading label={label} progress={progress} />;
  if (document.kind === "excel") return <FileExcel source={document} position={position} onError={setError} />;
  return <OfficeReader source={document} position={position} onError={setError} />;
}

function OfficeReader({ source, position, onError }: {
  source: WordDocument | Presentation;
  position: FileScrollPosition;
  onError: (error: unknown) => void;
}) {
  const reader = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const deck = source.kind === "powerpoint" ? source : undefined;
  const [page, setPage] = useState(Math.min(position.page ?? 1, deck?.pageCount ?? 1));
  const [paper, setPaper] = useState<{ naturalWidth: number; naturalHeight: number }>();
  const size = deck ?? paper;
  const view = useDiagramViewport(size, source.kind, position);

  function goTo(target: number) {
    if (!deck || target < 1 || target > deck.pageCount || target === page) return;
    view.resetScroll();
    position.page = target;
    setPage(target);
  }

  const navigate = useEffectEvent(goTo);
  useLayoutEffect(() => {
    const container = surface.current!;
    try {
      return source.kind === "word" ? source.mount(container, setPaper) : source.mountSlide(container, page, { navigate, onError });
    } catch (reason) {
      onError(reason);
    }
  }, [source, page, onError]);

  useLayoutEffect(() => {
    const element = reader.current!;
    if (element.parentElement === document.activeElement) element.focus({ preventScroll: true });
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (!deck || event.defaultPrevented || event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    switch (event.key) {
      case "ArrowLeft": case "PageUp": goTo(page - 1); break;
      case "ArrowRight": case "PageDown": goTo(page + 1); break;
      case "Home": goTo(1); break;
      case "End": goTo(deck.pageCount); break;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <div ref={reader} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none" role="group" tabIndex={0}
      aria-label={deck ? "PowerPoint 阅读器" : "Word 阅读器"} onKeyDown={onKeyDown}>
      <div className="flex min-h-0 flex-1">
        {deck && (
          <ThumbnailList deck={deck} current={page} onSelect={(next) => {
            goTo(next);
            reader.current?.focus({ preventScroll: true });
          }} />
        )}
        <ScrollArea
          horizontal
          className="min-h-0 min-w-0 flex-1 bg-muted/40"
          viewportRef={view.setViewport}
          viewportClassName="overscroll-contain"
          contentProps={{ className: "flex min-h-full w-max", style: { minWidth: "100%", padding: view.padding } }}
        >
          <div className={cn("relative m-auto shrink-0 overflow-clip select-text", deck && "bg-white text-black shadow-sm", !size && "invisible")}
            style={size && { width: size.naturalWidth * view.scale, height: size.naturalHeight * view.scale }}>
            <div ref={surface} className="w-max origin-top-left" style={{ transform: "scale(" + view.scale + ")" }} />
          </div>
        </ScrollArea>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 border-t border-border/70 px-1 py-1.5 text-xs text-muted-foreground tabular-nums">
        {deck && <PageControls page={page} total={deck.pageCount} goTo={goTo} />}
        <ZoomControls view={view} ready={!!size} fitPage={!!deck} />
      </div>
    </div>
  );
}

const THUMBNAIL_WIDTH = 88;

function ThumbnailList({ deck, current, onSelect }: {
  deck: Presentation;
  current: number;
  onSelect: (page: number) => void;
}) {
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [current]);

  return (
    <ScrollArea aria-label="幻灯片缩略图" className="min-h-0 shrink-0 border-r bg-background"
      viewportClassName="overscroll-contain" contentProps={{ className: "flex flex-col gap-2 p-2 pr-3" }}>
      {Array.from({ length: deck.pageCount }, (_, i) => (
        <button key={i} type="button" ref={i + 1 === current ? active : undefined} aria-current={i + 1 === current ? "page" : undefined}
          aria-label={"第 " + (i + 1) + " 张幻灯片"} onClick={() => onSelect(i + 1)}
          className="group/slide flex flex-col items-center gap-1 text-xs text-muted-foreground tabular-nums hover:text-foreground aria-[current=page]:text-foreground">
          <Thumbnail deck={deck} page={i + 1} />
          {i + 1}
        </button>
      ))}
    </ScrollArea>
  );
}

function Thumbnail({ deck, page }: { deck: Presentation; page: number }) {
  const surface = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => deck.mountThumbnail(surface.current!, page), [deck, page]);
  const scale = THUMBNAIL_WIDTH / deck.naturalWidth;
  return (
    <span aria-hidden inert className="corner-squircle pointer-events-none overflow-hidden rounded-md bg-white text-left text-black ring-1 ring-border group-hover/slide:ring-foreground/40 group-aria-[current=page]/slide:ring-2 group-aria-[current=page]/slide:ring-primary"
      style={{ width: THUMBNAIL_WIDTH, height: deck.naturalHeight * scale }}>
      <span ref={surface} className="block origin-top-left"
        style={{ width: deck.naturalWidth, height: deck.naturalHeight, transform: "scale(" + scale + ")" }} />
    </span>
  );
}
