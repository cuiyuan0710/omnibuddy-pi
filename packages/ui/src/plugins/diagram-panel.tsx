import { Copy, Maximize2, X } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CodeBlock, StreamdownContext, useIsCodeFenceIncomplete } from "streamdown";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { blockAction, blockActions, blockHeader } from "@/features/agent/response-block-styles";
import { cn } from "@/lib/utils";

export type DiagramView = {
  fullscreen: boolean;
  source: boolean;
  setSource: (source: boolean) => void;
};

export function DiagramDialog({ title, children }: {
  title: string;
  children: (view: DiagramView) => ReactNode;
}) {
  const [source, setSource] = useState(false);
  return (
    <Dialog>
      {children({ source, setSource, fullscreen: false })}
      <DialogContent contentMotion="none" showCloseButton={false} className="flex h-dvh max-w-none flex-col gap-0 rounded-none bg-background p-0 sm:max-w-none">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children({ source, setSource, fullscreen: true })}
      </DialogContent>
    </Dialog>
  );
}

type DiagramPanelProps = DiagramView & {
  name: string;
  language: string;
  code: string;
  failed: boolean;
  controls?: ReactNode;
  download: ReactNode;
  children: ReactNode;
};

export function DiagramPanel({
  name, language, code, failed, source, setSource, fullscreen, controls, download, children,
}: DiagramPanelProps) {
  const context = useContext(StreamdownContext);
  const incomplete = useIsCodeFenceIncomplete();
  const showCode = source || failed;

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
      data-streamdown={`${name.toLowerCase()}-block`}
      className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden", fullscreen ? "flex-1" : "corner-squircle my-4 rounded-4xl border")}
    >
      <div className={blockHeader}>
        <div role="group" aria-label={`${name} 视图`} className="flex items-center gap-0.5">
          {(["代码", "图表"] as const).map((label) => (
            <button
              type="button"
              key={label}
              aria-pressed={label === "代码" ? showCode : !showCode}
              className="h-7 rounded-md px-2.5 font-medium text-muted-foreground hover:text-foreground disabled:opacity-50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              disabled={label === "图表" && failed}
              title={label === "图表" && failed ? `图表未能生成，请检查 ${name} 源码` : undefined}
              onClick={() => setSource(label === "代码")}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="图表操作" className={blockActions}>
          {!showCode && controls}
          <button type="button" className={blockAction} title="复制图表源码" aria-label="复制图表源码" onClick={copySource}><Copy /></button>
          {download}
          {fullscreen ? (
            <DialogClose className={blockAction} title="关闭全屏" aria-label="关闭全屏"><X /></DialogClose>
          ) : (
            <DialogTrigger className={blockAction} title="全屏查看" aria-label="全屏查看"><Maximize2 /></DialogTrigger>
          )}
        </div>
      </div>
      {showCode && (
        <ScrollArea
          horizontal
          className={cn("response-code min-h-0 bg-background", fullscreen && "flex-1")}
          viewportClassName={fullscreen ? undefined : "h-auto max-h-100"}
        >
          <StreamdownContext.Provider value={{ ...context, codeBlockMaxHeight: 0 }}>
            <CodeBlock code={code} language={language} isIncomplete={incomplete} lineNumbers={context.lineNumbers} />
          </StreamdownContext.Provider>
        </ScrollArea>
      )}
      <div className={showCode ? "hidden" : "contents"}>{children}</div>
    </div>
  );
}
