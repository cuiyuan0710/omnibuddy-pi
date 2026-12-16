import { Copy, Download, Maximize2, Minus, Monitor, Moon, Plus, Scan, Sun, X } from "lucide-react";
import { memo, useContext, useState } from "react";
import { toast } from "sonner";
import { CodeBlock, StreamdownContext, useIsCodeFenceIncomplete } from "streamdown";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ResolvedThemeContext } from "@/hooks/use-theme";
import { cn } from "@/lib/utils";
import { useInitialDiagram } from "./history-content";
import { useMermaidPreview } from "./mermaid-render";
import { palettes } from "./mermaid-theme";
import { blockAction as action, blockActions, blockHeader } from "./response-block-styles";
import { useDiagramViewport } from "./use-diagram-viewport";

const modes = { auto: "跟随应用", light: "浅色", dark: "深色" };
type Mode = keyof typeof modes;

function downloadDiagram(format: "svg" | "png" | "mmd", code: string, image?: HTMLImageElement) {
  try {
    const link = document.createElement("a");
    link.download = `diagram.${format}`;
    if (format === "mmd") {
      link.href = `data:text/plain;charset=utf-8,${encodeURIComponent(code)}`;
    } else if (image && format === "svg") {
      link.href = image.src;
    } else if (image) {
      const canvas = document.createElement("canvas");
      const scale = Math.min(2, 8192 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.ceil(image.naturalWidth * scale);
      canvas.height = Math.ceil(image.naturalHeight * scale);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      link.href = canvas.toDataURL("image/png");
    } else return;
    link.click();
  } catch {
    toast.error("图表下载失败");
  }
}

function DiagramDownload({ code, image }: { code: string; image?: HTMLImageElement }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={action} title="下载图表" aria-label="下载图表"><Download /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" animated={false}>
        {(["svg", "png", "mmd"] as const).map((format) => (
          <DropdownMenuItem key={format} disabled={!image && format !== "mmd"} onClick={() => downloadDiagram(format, code, image)}>
            {format === "mmd" ? "Mermaid 源码" : format.toUpperCase()}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DiagramTheme({ mode, setMode }: { mode: Mode; setMode: (mode: Mode) => void }) {
  const Icon = { auto: Monitor, light: Sun, dark: Moon }[mode];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={action} title={`图表主题 · ${modes[mode]}`} aria-label="切换图表主题">
        <Icon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" animated={false}>
        <DropdownMenuRadioGroup value={mode} onValueChange={setMode}>
          <DropdownMenuRadioItem value="auto"><Monitor />跟随应用</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light"><Sun />浅色</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark"><Moon />深色</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DiagramSource({ code, fullscreen }: { code: string; fullscreen: boolean }) {
  const context = useContext(StreamdownContext);
  const incomplete = useIsCodeFenceIncomplete();
  return (
    <ScrollArea
      horizontal
      className={cn("response-code min-h-0 bg-background", fullscreen && "flex-1")}
      viewportClassName={fullscreen ? undefined : "h-auto max-h-100"}
    >
      <StreamdownContext.Provider value={{ ...context, codeBlockMaxHeight: 0 }}>
        <CodeBlock code={code} language="mermaid" isIncomplete={incomplete} />
      </StreamdownContext.Provider>
    </ScrollArea>
  );
}

type DiagramPanelProps = ReturnType<typeof useMermaidPreview> & {
  code: string;
  source: boolean;
  setSource: (source: boolean) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  fullscreen?: boolean;
};

function DiagramPanel({
  code, frame, failed, source, setSource, mode, setMode, fullscreen = false,
}: DiagramPanelProps) {
  const showCode = source || failed;
  const image = frame?.image;
  const view = useDiagramViewport(image, fullscreen);

  async function copySource() {
    try {
      await navigator.clipboard.writeText(code);
      toast.success("已复制图表源码");
    } catch {
      toast.error("图表源码复制失败");
    }
  }

  return (
    <div
      dir="ltr"
      data-streamdown="mermaid-block"
      className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden", fullscreen ? "flex-1" : "corner-squircle my-4 rounded-lg border")}
    >
      <div className={blockHeader}>
        <div role="group" aria-label="Mermaid 视图" className="flex items-center gap-0.5">
          {(["代码", "图表"] as const).map((label) => (
            <button
              type="button"
              key={label}
              aria-pressed={label === "代码" ? showCode : !showCode}
              className="h-7 rounded-md px-2.5 font-medium text-muted-foreground hover:text-foreground disabled:opacity-50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              disabled={label === "图表" && failed}
              title={label === "图表" && failed ? "图表未能生成，请检查 Mermaid 语法" : undefined}
              onClick={() => setSource(label === "代码")}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="图表操作" className={blockActions}>
          {!showCode && <>
            <DiagramTheme mode={mode} setMode={setMode} />
            <span className="mx-1 h-3.5 w-px bg-foreground/15" />
            <button type="button" className={action} title="缩小" aria-label="缩小" disabled={!image || !view.canZoomOut} onClick={view.zoomOut}>
              <Minus />
            </button>
            <button type="button" className={cn(action, "w-11 tabular-nums")} title="原始大小" disabled={!image} onClick={view.actualSize}>
              {image ? `${Math.round(view.scale * 100)}%` : "—"}
            </button>
            <button type="button" className={action} title="放大" aria-label="放大" disabled={!image || !view.canZoomIn} onClick={view.zoomIn}>
              <Plus />
            </button>
            <button type="button" className={action} title="适应窗口" aria-label="适应窗口" disabled={!image} onClick={view.fit}>
              <Scan />
            </button>
            <span className="mx-1 h-3.5 w-px bg-foreground/15" />
          </>}
          <button type="button" className={action} title="复制图表源码" aria-label="复制图表源码" onClick={copySource}><Copy /></button>
          <DiagramDownload code={code} image={image} />
          {fullscreen ? (
            <DialogClose className={action} title="关闭全屏" aria-label="关闭全屏"><X /></DialogClose>
          ) : (
            <DialogTrigger className={action} title="全屏查看" aria-label="全屏查看"><Maximize2 /></DialogTrigger>
          )}
        </div>
      </div>
      {showCode && <DiagramSource code={code} fullscreen={fullscreen} />}
      {frame && image ? (
        <ScrollArea
          horizontal
          viewportRef={view.setViewport}
          viewportClassName={fullscreen ? undefined : "overflow-y-hidden!"}
          className={cn("min-h-0", fullscreen ? "flex-1" : "max-h-[min(60vh,520px)] min-h-36", showCode && "hidden")}
          style={{
            backgroundColor: palettes[frame.theme].background,
            height: fullscreen ? undefined : image.naturalHeight + view.padding * 2,
          }}
          contentProps={{
            className: cn("flex min-h-full select-none", view.canDrag && "cursor-grab touch-none active:cursor-grabbing"),
            style: { padding: view.padding },
            onPointerDown: view.onPointerDown,
            onPointerMove: view.onPointerMove,
          }}
        >
          <img
            src={image.src}
            alt="Mermaid 图表"
            draggable={false}
            className="m-auto max-w-none shrink-0"
            style={{ width: image.naturalWidth * view.scale, height: image.naturalHeight * view.scale }}
          />
        </ScrollArea>
      ) : !showCode && (
        <div className="px-4 py-6 text-center text-sm text-muted-foreground">正在生成图表…</div>
      )}
    </div>
  );
}

export const ResponseMermaid = memo(function ResponseMermaid({ code }: { code: string }) {
  const appTheme = useContext(ResolvedThemeContext);
  const [source, setSource] = useState(false);
  const [mode, setMode] = useState<Mode>("auto");
  const incomplete = useIsCodeFenceIncomplete();
  const preview = useMermaidPreview(code, incomplete, mode === "auto" ? appTheme : mode);
  useInitialDiagram(!incomplete && !preview.frame && !preview.failed);
  const props = { code, source, setSource, mode, setMode, ...preview };
  return (
    <Dialog>
      <DiagramPanel {...props} />
      <DialogContent contentMotion="none" showCloseButton={false} className="flex h-dvh max-w-none flex-col gap-0 rounded-none bg-background p-0 sm:max-w-none">
        <DialogTitle className="sr-only">Mermaid 图表</DialogTitle>
        <DiagramPanel {...props} fullscreen />
      </DialogContent>
    </Dialog>
  );
});
