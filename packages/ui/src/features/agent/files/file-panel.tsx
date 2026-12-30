import {
  ALargeSmall, ChevronRight, CodeXml, Copy, Eye, Folder, FolderOpen, Globe, Minus, Plus, RefreshCw, Search,
  SquareTerminal, WrapText,
} from "lucide-react";
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { AppIcon } from "@/components/app/app-icon";
import { ShortcutKeys } from "@/components/app/shortcut-keys";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { useShortcut, useShortcuts } from "@/hooks/use-shortcut";
import { cn } from "@/lib/utils";
import { PanelResizeHandle, useParentWidth } from "../panel-resize-handle";
import { FileAction, FileTooltips } from "./file-panel-controls";
import {
  activeFileTab, DEFAULT_FILE_FONT_SIZE, openPanelTab, refreshFiles, updateFileView,
  type FileBrowserProps, type FileFinder, type FilePanelStore, type FileTab,
} from "./file-panel-state";
import { FilePreview } from "./file-preview";
import { FileTabs } from "./file-tabs";
import { ReviewIcon } from "./review-controls";
import { ReviewPanel } from "./review-panel";
import { FileTree, useDirectoryWatch } from "./file-tree";
import { copyFilePath } from "./file-tree-row";
import { FileTypeIcon } from "./file-type-icon";

export type FilePanelProps = FileBrowserProps & { projectName?: string; cwd?: string; onReconnect?: () => Promise<void> };

const MIN_TREE_WIDTH = 160;
const MIN_PREVIEW_WIDTH = 200;

export const FilePanel = memo(function FilePanel(props: FilePanelProps) {
  const { store } = props;
  const tab = useStore(store, activeFileTab);
  const panelId = useId();
  return (
    <FileTooltips>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <FileTabs store={store} panelId={panelId} />
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${panelId}-${tab.id}`}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {tab.view === "create" ? <CreatePanel store={store} /> : tab.view === "review"
            ? <ReviewPanel {...props} selection={tab.review} /> : <FileBrowser {...props} tab={tab} />}
        </div>
      </div>
    </FileTooltips>
  );
});

const cards = [
  { action: "panel.review", icon: ReviewIcon },
  { action: "panel.browser", icon: Globe },
  { action: "panel.terminal", icon: SquareTerminal },
  { action: "file.open", icon: Folder },
] as const;

function CreatePanel({ store }: { store: FilePanelStore }) {
  const shortcuts = useShortcuts();

  return (
    <div className="@container flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-5 pt-10">
      {cards.map(({ action, icon }) => {
        const { keys, label, planned } = shortcuts[action];
        return (
          <button
            key={action}
            type="button"
            disabled={planned}
            title={planned ? "暂未开放" : undefined}
            onClick={action === "file.open" ? () => openPanelTab(store, "files")
              : action === "panel.review" ? () => openPanelTab(store, "review") : undefined}
            aria-keyshortcuts={planned ? undefined : keys.join("+")}
            className={cn(
              "corner-squircle mx-auto flex h-10.5 w-full max-w-[560px] shrink-0 items-center gap-2 rounded-xl border bg-muted/60 px-3.5 text-[13px] outline-none select-none",
              "enabled:hover:bg-foreground/[0.055] focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-foreground/60",
            )}
          >
            <AppIcon icon={icon} className="text-muted-foreground" aria-hidden />
            {label}
            <ShortcutKeys action={action} className="ml-auto in-disabled:opacity-60 @max-[13rem]:hidden" />
          </button>
        );
      })}
    </div>
  );
}

function FileBrowser({ projectName, cwd, onReconnect, tab, ...browser }: FilePanelProps & { tab: FileTab }) {
  const { scope, store } = browser;
  const shortcuts = useShortcuts();
  const [online, setOnline] = useState<boolean | undefined>(onReconnect ? undefined : true);
  const { path, previewMode, wrapLines } = tab;
  const previewInfo = useStore(store, (state) => state.previewInfo);
  const showTree = useStore(store, (state) => state.showTree);
  const preferredTreeWidth = useStore(store, (state) => state.treeWidth);
  const compactPreview = useStore(store, (state) => state.compactPreview);
  const panel = useRef<HTMLDivElement>(null);
  const tree = useRef<HTMLElement>(null);
  const preview = useRef<HTMLElement>(null);
  const finder = useStore(store, (state) => state.finder);
  const treeId = useId();
  const revision = useStore(store, (state) => state.revision);
  const panelWidth = useParentWidth(panel);
  const wide = panelWidth >= 520;
  const maxTreeWidth = panelWidth - MIN_PREVIEW_WIDTH;
  const treeWidth = Math.max(MIN_TREE_WIDTH, Math.min(preferredTreeWidth, maxTreeWidth));

  const title = scope.kind === "daily" ? "当前会话文件" : projectName?.trim() || "项目文件";
  const activePreview = online && path && previewInfo?.path === path ? previewInfo : undefined;
  const canRender = activePreview?.kind === "text" && activePreview.format !== "text";
  const source = previewMode === "source";
  const canWrap = activePreview?.kind === "text" && (!canRender || source);
  const canFind = activePreview?.kind === "text" || activePreview?.kind === "pdf";
  const canResize = canWrap || activePreview?.format === "markdown";
  const compactActions = canResize && panelWidth < 320;
  // A new tab can show the picker without changing the user's directory preference.
  const treeVisible = wide && path ? showTree : !compactPreview;
  const previewVisible = wide || !treeVisible;

  // Keep the SSH root listener mounted while disconnected. Removing the
  // content below invalidates pending reads and drops the old file body.
  useDirectoryWatch(browser, "", revision, setOnline);

  useLayoutEffect(() => {
    if (!online || !path || !previewVisible || finder) return;
    const focused = document.activeElement;
    if (focused?.closest("[data-file-reference]") || (!treeVisible && (focused === document.body || tree.current?.contains(focused)))) {
      preview.current?.focus({ preventScroll: true });
    }
  }, [online, path, previewVisible, treeVisible, finder, tab.scroll]);

  function openFinder(mode: FileFinder["mode"]) {
    if (!canFind || (mode === "line" && activePreview.kind !== "text")) return;
    if (mode === "find" && !source && (activePreview.format === "svg" || activePreview.format === "mermaid")) {
      updateFileView(store, { previewMode: "source" });
    }
    store.setState({ finder: { mode }, compactPreview: true });
  }

  function closeFinder() {
    store.setState({ finder: undefined });
    preview.current?.focus({ preventScroll: true });
  }

  const canJump = activePreview?.kind === "text";
  useShortcut("file.search", () => openFinder("find"), { enabled: canFind, target: panel });
  useShortcut("file.goToLine", () => openFinder("line"), { enabled: canJump, target: panel });
  useShortcut("file.closeSearch", closeFinder, { enabled: Boolean(finder), target: panel });
  const previewKeys = [
    canFind && shortcuts["file.search"].keys.join("+"),
    canJump && shortcuts["file.goToLine"].keys.join("+"),
  ].filter(Boolean).join(" ");

  const copy = path && <FileAction icon={Copy} label="复制相对路径" onClick={() => void copyFilePath(path)} />;
  const wrap = canWrap && <FileAction icon={WrapText} label="自动换行" pressed={wrapLines} onClick={() => updateFileView(store, { wrapLines: !wrapLines })} />;

  function toggleTree() {
    store.setState(wide && path ? { showTree: !showTree } : { compactPreview: !compactPreview, finder: undefined });
  }

  return (
    <div ref={panel} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="@container flex h-10 shrink-0 items-center gap-0.5 border-b border-border/70 px-2">
        <FileAction
          icon={FolderOpen}
          label={treeVisible ? "隐藏文件目录" : "显示文件目录"}
          aria-expanded={treeVisible}
          aria-controls={treeId}
          onClick={toggleTree}
        />
        <FileTooltips side="bottom">
          {path ? (
            <FileBreadcrumb key={path} rootLabel={title} path={path} />
          ) : (
            <TooltipTrigger render={<h3 />} payload={title} className="min-w-0 flex-1 truncate px-1 text-xs font-medium">
              {title}
            </TooltipTrigger>
          )}
        </FileTooltips>
        {canRender && (
          <FileAction
            icon={source ? Eye : CodeXml}
            label={source ? "查看预览" : "查看源码"}
            onClick={() => updateFileView(store, { previewMode: source ? "rendered" : "source" })}
          />
        )}
        {canResize && <FileFontSize store={store}>{compactActions && <>{wrap}{copy}</>}</FileFontSize>}
        {!compactActions && wrap}
        {canFind && (
          <FileAction icon={Search} label="搜索文件内容" shortcut="file.search" pressed={!!finder} onClick={() => finder ? closeFinder() : openFinder("find")} />
        )}
        {!compactActions && copy}
        <FileAction icon={RefreshCw} label="刷新文件" disabled={!online} onClick={() => refreshFiles(store)} />
      </header>
      {online === false && (
        <Button type="button" variant="outline" size="sm" className="corner-squircle m-auto transition-none" onClick={onReconnect}>
          重新连接 SSH
        </Button>
      )}
      {online && (
        <div className="flex min-h-0 flex-1">
          <section
            ref={tree}
            id={treeId}
            aria-label="文件目录"
            style={{ width: wide && treeVisible ? treeWidth : undefined }}
            className={cn(
              "relative min-w-0 flex-col",
              treeVisible ? "flex" : "hidden",
              wide ? "shrink-0" : "flex-1",
            )}
          >
            <FileTree {...browser} cwd={cwd} />
            {wide && treeVisible && (
              <PanelResizeHandle
                panel={tree}
                edge="right"
                id={treeId}
                label="调整文件目录宽度"
                min={MIN_TREE_WIDTH}
                max={maxTreeWidth}
                width={treeWidth}
                onResize={(treeWidth) => store.setState({ treeWidth })}
              />
            )}
          </section>
          <section ref={preview} tabIndex={0} aria-label="文件预览" aria-keyshortcuts={previewKeys || undefined}
            className={cn("min-w-0 flex-1 flex-col outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset", previewVisible ? "flex" : "hidden")}>
            {path ? (
              <FilePreview key={path} {...browser} cwd={cwd} path={path} onOpenFinder={openFinder} onCloseFinder={closeFinder} />
            ) : (
              <p className="m-auto px-6 text-center text-xs text-muted-foreground">选择文件以查看内容</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function FileFontSize({ store, children }: { store: FilePanelStore; children: ReactNode }) {
  const size = useStore(store, (state) => state.fontSize);
  const [open, setOpen] = useState(false);
  const setSize = (fontSize: number) => store.setState({ fontSize });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        render={<PopoverTrigger render={<Button type="button" variant="ghost" size="icon-sm" className="corner-squircle rounded-lg text-muted-foreground transition-none" />} />}
        payload="阅读设置" aria-label="阅读设置" disabled={open}
      >
        <AppIcon icon={ALargeSmall} aria-hidden />
      </TooltipTrigger>
      <PopoverContent align="end" aria-label="阅读设置" className="corner-squircle w-auto animate-none! flex-row items-center gap-1 p-1.5">
        <FileTooltips>
          <FileAction icon={Minus} label="减小字号" disabled={size <= 10} onClick={() => setSize(size - 1)} />
          <TooltipTrigger type="button" payload="恢复默认字号" aria-label="恢复默认字号" onClick={() => setSize(DEFAULT_FILE_FONT_SIZE)}
            className="corner-squircle h-7 min-w-11 rounded-lg text-xs tabular-nums hover:bg-muted">{size} px</TooltipTrigger>
          <FileAction icon={Plus} label="增大字号" disabled={size >= 24} onClick={() => setSize(size + 1)} />
          {children}
        </FileTooltips>
      </PopoverContent>
    </Popover>
  );
}

function FileBreadcrumb({ rootLabel, path }: { rootLabel: string; path: string }) {
  const segments = [rootLabel, ...path.split("/").filter(Boolean)];

  // Anchor overflow to the filename as the panel resizes or preview actions appear.
  return (
    <TooltipTrigger
      render={<nav />}
      aria-label="当前文件路径"
      payload={segments.join("/")}
      className="flex min-w-0 flex-1 flex-row-reverse overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <ol className="flex w-max min-w-full shrink-0 items-center gap-1 whitespace-nowrap text-xs">
        {segments.map((segment, index) => (
          <li key={`${index}-${segment}`} className="flex min-w-0 shrink-0 items-center gap-1">
            {index > 0 && <AppIcon icon={ChevronRight} className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />}
            {index === segments.length - 1 && <FileTypeIcon name={segment} size={14} />}
            <span aria-current={index === segments.length - 1 ? "page" : undefined} className={index === segments.length - 1 ? "font-medium" : "text-muted-foreground"}>
              {segment}
            </span>
          </li>
        ))}
      </ol>
    </TooltipTrigger>
  );
}
