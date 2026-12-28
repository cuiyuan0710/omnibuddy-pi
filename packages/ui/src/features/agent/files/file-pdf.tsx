import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useDiagramViewport } from "../use-diagram-viewport";
import { DocumentLoading, fileReadError } from "./file-panel-controls";
import type { DocumentReaderProps } from "./file-document-source";
import type { FileFinder, FileScrollPosition } from "./file-panel-state";
import { PageControls, ZoomControls } from "./file-reader-controls";
import { PdfSearch } from "./file-pdf-search";
import { pdfSource, type PdfPreview } from "./file-pdf-source";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const assets = new URL("./pdfjs/", document.baseURI).href;
const options = {
  cMapUrl: assets + "cmaps/",
  standardFontDataUrl: assets + "standard_fonts/",
  wasmUrl: assets + "wasm/",
  iccUrl: assets + "iccs/",
};
const loading = <DocumentLoading label="PDF" />;

type PdfSearchProps = { finder?: FileFinder; onCloseFinder: () => void };

export default function FilePdf({ preview, position, read, path, store, finder, onCloseFinder }: DocumentReaderProps & PdfSearchProps & { preview: PdfPreview }) {
  const [error, setError] = useState<unknown>();
  const file = useMemo(() => pdfSource(preview, read, setError), [preview, read]);

  useEffect(() => {
    if (error) return fileReadError(store, "无法预览 PDF", path, error);
  }, [error, path, store]);

  if (error) return null;
  return (
    <Document
      className="flex min-h-0 min-w-0 flex-1 flex-col justify-center"
      file={file}
      options={options}
      suspense={false}
      loading={loading}
      error={null}
      onPassword={(cancel) => {
        cancel(null);
        setError(new Error("该 PDF 需要密码，暂不支持预览"));
      }}
      onSourceError={setError}
      onLoadError={setError}
    >
      {({ pdf }) => <PdfReader pdf={pdf} position={position} onError={setError} finder={finder} onCloseFinder={onCloseFinder} />}
    </Document>
  );
}

type PageSize = { naturalWidth: number; naturalHeight: number };

function PdfReader({ pdf, position, onError, finder, onCloseFinder }: PdfSearchProps & {
  pdf: PDFDocumentProxy;
  position: FileScrollPosition;
  onError: (reason: unknown) => void;
}) {
  const total = pdf.numPages;
  const reader = useRef<HTMLDivElement>(null);
  const [layerRevision, onTextLayer] = useReducer((revision: number) => revision + 1, 0);
  const [page, setPage] = useState(Math.min(position.page ?? 1, total));
  const [size, setSize] = useState<PageSize>();
  const view = useDiagramViewport(size, "pdf", position);

  function goTo(target: number) {
    const next = Number.isInteger(target) ? Math.min(total, Math.max(1, target)) : page;
    if (next === page) return;
    position.page = next;
    position.left = position.top = 0;
    setSize(undefined);
    setPage(next);
  }

  return (
    <div
      ref={reader}
      className="flex min-h-0 flex-1 flex-col outline-none"
      tabIndex={0}
      role="group"
      aria-label="PDF 阅读器"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        goTo(page + (event.key === "ArrowLeft" ? -1 : 1));
      }}
    >
      {finder && <PdfSearch reader={reader} layerRevision={layerRevision} pdf={pdf} page={page} goTo={goTo} finder={finder} onClose={onCloseFinder} />}
      <ScrollArea
        horizontal
        className="min-h-0 min-w-0 flex-1 bg-muted/40"
        viewportRef={view.setViewport}
        viewportClassName="overscroll-contain"
        contentProps={{ className: "flex min-h-full w-max", style: { minWidth: "100%", padding: view.padding } }}
      >
        <PdfPage key={page} page={page} size={size} onSize={setSize} zoom={view.scale} onError={onError} onTextLayer={onTextLayer} />
      </ScrollArea>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 border-t border-border/70 px-1 py-1.5 text-xs text-muted-foreground tabular-nums">
        <PageControls page={page} total={total} goTo={goTo} />
        <ZoomControls view={view} ready={!!size} />
      </div>
    </div>
  );
}

function PdfPage({ page, size, onSize, zoom, onError, onTextLayer }: {
  onTextLayer: () => void;
  page: number;
  size?: PageSize;
  onSize: (size: PageSize) => void;
  zoom: number;
  onError: (reason: unknown) => void;
}) {
  const [renderZoom, setRenderZoom] = useState<number>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const snapshot = useRef<HTMLCanvasElement>(null);
  const scale = renderZoom ?? zoom;
  useLayoutEffect(() => {
    if (!size || renderZoom === zoom) return;
    if (!renderZoom) {
      setRenderZoom(zoom);
      return;
    }
    // Resize the visible bitmap during wheel gestures and panel drags. Keep a
    // copy while react-pdf replaces the canvas at the final resolution.
    const timer = window.setTimeout(() => {
      const previous = canvas.current;
      const copy = snapshot.current;
      if (previous?.width && previous.style.visibility !== "hidden" && copy) {
        copy.width = previous.width;
        copy.height = previous.height;
        copy.getContext("2d")?.drawImage(previous, 0, 0);
        copy.hidden = false;
      }
      setRenderZoom(zoom);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [size, zoom, renderZoom]);

  const width = (size?.naturalWidth ?? 1) * scale;
  const height = (size?.naturalHeight ?? 1) * scale;
  // Bound the backing canvas on high-DPI screens and oversized paper formats.
  const pixelRatio = Math.min(window.devicePixelRatio, 8192 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
  return (
    <div
      className="relative m-auto shrink-0 overflow-hidden shadow-sm select-text"
      style={size && { width: size.naturalWidth * zoom, height: size.naturalHeight * zoom }}
    >
      <div className="w-max origin-top-left" style={{ transform: "scale(" + zoom / scale + ")" }}>
        <Page
          pageNumber={page}
          scale={scale}
          devicePixelRatio={pixelRatio}
          canvasRef={canvas}
          renderMode={size ? "canvas" : "none"}
          renderTextLayer={!!size}
          onRenderTextLayerSuccess={onTextLayer}
          renderAnnotationLayer={false}
          suspense={false}
          loading={loading}
          error={null}
          onLoadSuccess={({ originalWidth, originalHeight }) => {
            if (!size) onSize({ naturalWidth: originalWidth, naturalHeight: originalHeight });
          }}
          onRenderSuccess={() => {
            const copy = snapshot.current;
            if (copy && !copy.hidden) {
              copy.hidden = true;
              copy.width = copy.height = 0;
            }
          }}
          onLoadError={onError}
          onRenderError={onError}
        />
      </div>
      <canvas ref={snapshot} hidden aria-hidden className="pointer-events-none absolute inset-0 size-full" />
    </div>
  );
}
