import { Download, Minus, Monitor, Moon, Plus, Scan, Sun } from "lucide-react";
import { memo, useContext, useState } from "react";
import { toast } from "sonner";
import type { CustomRendererProps } from "streamdown";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ResolvedThemeContext } from "@/hooks/use-theme";
import { cn } from "@/lib/utils";
import { DiagramDialog, DiagramPanel, type DiagramView } from "@/plugins/diagram-panel";
import { useInitialContent } from "./history-content";
import { useMermaidPreview } from "./mermaid-render";
import { palettes } from "./mermaid-theme";
import { blockAction as action } from "./response-block-styles";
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

type MermaidPanelProps = DiagramView & ReturnType<typeof useMermaidPreview> & {
  code: string;
  mode: Mode;
  setMode: (mode: Mode) => void;
};

function MermaidPanel({ code, frame, failed, mode, setMode, ...panel }: MermaidPanelProps) {
  const { fullscreen } = panel;
  const image = frame?.image;
  const view = useDiagramViewport(image, fullscreen ? "fullscreen" : "inline");

  return (
    <DiagramPanel
      {...panel}
      name="Mermaid"
      language="mermaid"
      code={code}
      failed={failed}
      controls={<>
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
      download={<DiagramDownload code={code} image={image} />}
    >
      {frame && image ? (
        <ScrollArea
          horizontal
          viewportRef={view.setViewport}
          viewportClassName={fullscreen ? undefined : "overflow-y-hidden!"}
          className={cn("min-h-0", fullscreen ? "flex-1" : "max-h-[min(60vh,520px)] min-h-36")}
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
      ) : (
        <div className="px-4 py-6 text-center text-sm text-muted-foreground">正在生成图表…</div>
      )}
    </DiagramPanel>
  );
}

export const ResponseMermaid = memo(function ResponseMermaid({ code, isIncomplete }: CustomRendererProps) {
  const appTheme = useContext(ResolvedThemeContext);
  const [mode, setMode] = useState<Mode>("auto");
  const preview = useMermaidPreview(code, isIncomplete, mode === "auto" ? appTheme : mode);
  useInitialContent(!isIncomplete && !preview.frame && !preview.failed);
  return (
    <DiagramDialog title="Mermaid 图表">
      {(view) => <MermaidPanel {...view} {...preview} code={code} mode={mode} setMode={setMode} />}
    </DiagramDialog>
  );
});
