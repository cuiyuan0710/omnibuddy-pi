import { Copy, Download, Minus, Plus, Scan } from "lucide-react";
import { memo, useContext, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { ResolvedThemeContext } from "@/hooks/use-theme";
import { cn } from "@/lib/utils";
import { renderMermaidFrame } from "../mermaid-render";
import { useDiagramViewport } from "../use-diagram-viewport";
import { FileAction } from "./file-panel-controls";
import { activeFileTab, updateFileView, type FilePanelStore, type FileScrollPosition } from "./file-panel-state";

type ImageProps = { name: string; position: FileScrollPosition };

function pngSnapshot(image: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  const { naturalWidth: width, naturalHeight: height } = image;
  const scale = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法转换图片");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法转换图片")), "image/png");
  });
}

async function copyImage(image: HTMLImageElement) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngSnapshot(image) })]);
    toast.success("已复制图片");
  } catch {
    toast.error("复制图片失败", { description: "请检查剪贴板权限，或下载原图。" });
  }
}

export const FileImage = memo(function FileImage({ src, name, position, diagram = false }: ImageProps & {
  src: string;
  diagram?: boolean;
}) {
  const [image, setImage] = useState<Pick<HTMLImageElement, "naturalWidth" | "naturalHeight">>();
  const view = useDiagramViewport(image, "file", position);
  const element = useRef<HTMLImageElement>(null);
  function download() {
    const link = document.createElement("a");
    link.download = diagram ? name.replace(/\.(mmd|mermaid)$/i, "") + ".svg" : name;
    link.href = src;
    link.click();
  }
  const percent = view.scale < 0.1 ? (view.scale * 100).toFixed(1) : Math.round(view.scale * 100);
  return (
    <>
      <ScrollArea
        horizontal
        className="min-h-0 min-w-0 flex-1"
        viewportRef={view.setViewport}
        viewportClassName="overscroll-contain"
        contentProps={{
          className: cn("flex min-h-full w-max select-none", view.canDrag && "cursor-grab touch-none active:cursor-grabbing"),
          style: { minWidth: "100%", padding: view.padding },
          onPointerDown: view.onPointerDown,
          onPointerMove: view.onPointerMove,
        }}
      >
        <img
          ref={element}
          src={src}
          alt={name}
          draggable={false}
          className={cn("m-auto max-w-none shrink-0", !diagram && "file-image-transparency", !image && "invisible")}
          style={image ? { width: image.naturalWidth * view.scale, height: image.naturalHeight * view.scale } : undefined}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setImage({ naturalWidth, naturalHeight })}
          onError={() => {
            setImage(undefined);
            toast.error("无法显示图片", { description: name });
          }}
        />
      </ScrollArea>
      {image && (
        <div role="group" aria-label="图片操作" className="flex min-h-10 shrink-0 flex-wrap items-center justify-center gap-0.5 border-t border-border/70 py-1">
          <FileAction icon={Minus} label="缩小" onClick={view.zoomOut} disabled={!view.canZoomOut} />
          <TooltipTrigger
            type="button"
            className="corner-squircle h-7 min-w-12 rounded-lg text-xs text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground"
            payload="原始大小"
            aria-label="原始大小"
            onClick={view.actualSize}
          >
            {percent}%
          </TooltipTrigger>
          <FileAction icon={Plus} label="放大" onClick={view.zoomIn} disabled={!view.canZoomIn} />
          <FileAction icon={Scan} label="适应窗口" onClick={view.fit} />
          <FileAction icon={Copy} label="复制图片" onClick={() => { if (element.current) void copyImage(element.current); }} />
          <FileAction icon={Download} label="下载图片" onClick={download} />
        </div>
      )}
    </>
  );
});

export function FileMermaid({ text, name, store, position }: ImageProps & { text: string; store: FilePanelStore }) {
  const theme = useContext(ResolvedThemeContext);
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let active = true;
    const tab = activeFileTab(store.getState());
    // Use the shared render queue, keeping file contents out of the chat cache.
    void renderMermaidFrame(text, theme).then(({ image }) => {
      if (active) setSrc(image.src);
    }).catch(() => {
      if (!active || activeFileTab(store.getState()).id !== tab.id) return;
      updateFileView(store, { previewMode: "source" });
      toast.error("Mermaid 图表无法渲染，已切换到源码", { description: name });
    });
    return () => { active = false; };
  }, [text, theme, name, store]);
  return src ? <FileImage src={src} name={name} position={position} diagram />
    : <p className="m-auto text-xs text-muted-foreground">正在生成图表…</p>;
}
