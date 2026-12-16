import { Copy, Download, Maximize2 } from "lucide-react";
import { cloneElement, isValidElement, useContext, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import {
  CodeBlockCopyButton,
  CodeBlockDownloadButton,
  StreamdownContext,
  TableCopyDropdown,
  TableDownloadDropdown,
  type Components,
  type ExtraProps,
} from "streamdown";
import { useStickToBottom } from "use-stick-to-bottom";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { MarkdownPluginsContext } from "@/plugins";
import { blockAction, blockActions, blockHeader } from "./response-block-styles";

function BlockScrollArea({ children, maxHeight, framed = true }: {
  children: ReactNode;
  maxHeight: number | string;
  framed?: boolean;
}) {
  const { isAnimating } = useContext(StreamdownContext);
  const { scrollRef, contentRef } = useStickToBottom({ initial: "instant", resize: "instant" });

  return (
    <ScrollArea
      horizontal
      className={cn("min-w-0 bg-background", framed && "corner-squircle rounded-md")}
      style={{ maxHeight: maxHeight || "none" }}
      viewportClassName={cn("h-auto max-h-[inherit]", framed && "corner-squircle border")}
      viewportRef={isAnimating ? scrollRef : undefined}
      contentProps={{ ref: isAnimating ? contentRef : undefined }}
    >
      {children}
    </ScrollArea>
  );
}

function TableActions() {
  return <>
    <TableCopyDropdown onError={() => toast.error("表格复制失败")} />
    <TableDownloadDropdown onError={() => toast.error("表格下载失败")} />
  </>;
}

function ResponseTable({ node: _node, className, ...props }: ComponentProps<"table"> & ExtraProps) {
  const { isAnimating, tableMaxHeight } = useContext(StreamdownContext);
  const table = (
    <table data-streamdown="table" className={cn("w-full divide-y divide-border", className)} {...props} />
  );
  return (
    <div data-streamdown="table-wrapper" className="group/table relative my-4 min-w-0 [&_th:last-child]:pr-26">
      <div
        role="group"
        aria-label="表格操作"
        className={cn(
          "corner-squircle absolute top-1.5 right-3 z-10 flex items-center gap-1 rounded-lg border bg-background p-0.5 leading-none shadow-sm",
          "pointer-events-none opacity-0 group-hover/table:pointer-events-auto group-hover/table:opacity-100",
          "has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
        )}
      >
        <TableActions />
        <Dialog>
          <DialogTrigger
            className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
            disabled={isAnimating}
            title="全屏查看表格"
            aria-label="全屏查看表格"
          >
            <Maximize2 className="size-3.5" />
          </DialogTrigger>
          <DialogContent
            contentMotion="none"
            data-streamdown="table-wrapper"
            className="flex h-dvh max-w-none flex-col rounded-none bg-background sm:max-w-none"
          >
            <DialogTitle className="sr-only">全屏表格</DialogTitle>
            <div className="flex items-center justify-end gap-1 pr-8"><TableActions /></div>
            <ScrollArea horizontal className="min-h-0 flex-1 [&_thead]:sticky [&_thead]:top-0">
              {table}
            </ScrollArea>
          </DialogContent>
        </Dialog>
      </div>
      <BlockScrollArea maxHeight={tableMaxHeight}>{table}</BlockScrollArea>
    </div>
  );
}

function ResponsePre({ children }: ComponentProps<"pre"> & ExtraProps) {
  const context = useContext(StreamdownContext);
  const { response } = useContext(MarkdownPluginsContext);
  if (!isValidElement<ComponentProps<"code"> & { "data-block"?: string }>(children)) return children;

  // Preserve Streamdown's fenced-code marker, syntax plugin and fence metadata.
  const block = cloneElement(children, { "data-block": "true" });
  const language = children.props.className?.match(/language-([^\s]+)/)?.[1] ?? "txt";
  const code = children.props.children;
  if (typeof code !== "string" || response.renderers.some((item) => item.language === language)) return block;

  return (
    <div className="response-code corner-squircle my-4 min-w-0 overflow-hidden rounded-lg border bg-background" dir="ltr">
      <div className={blockHeader}>
        <span data-streamdown="code-block-header" data-language={language} className="ml-1 truncate font-mono font-medium text-muted-foreground lowercase">
          {language}
        </span>
        <div role="group" aria-label="代码操作" className={blockActions} data-streamdown="code-block-actions">
          <CodeBlockCopyButton
            className={blockAction}
            code={code}
            title="复制代码"
            aria-label="复制代码"
            onCopy={() => toast.success("已复制代码")}
            onError={() => toast.error("代码复制失败")}
          >
            <Copy />
          </CodeBlockCopyButton>
          <CodeBlockDownloadButton
            className={blockAction}
            code={code}
            language={language}
            title="下载代码"
            aria-label="下载代码"
            onError={() => toast.error("代码下载失败")}
          >
            <Download />
          </CodeBlockDownloadButton>
        </div>
      </div>
      <BlockScrollArea maxHeight={context.codeBlockMaxHeight} framed={false}>
        <StreamdownContext.Provider value={{ ...context, controls: false, codeBlockMaxHeight: 0 }}>
          {block}
        </StreamdownContext.Provider>
      </BlockScrollArea>
    </div>
  );
}

export const responseComponents = { table: ResponseTable, pre: ResponsePre } satisfies Components;
