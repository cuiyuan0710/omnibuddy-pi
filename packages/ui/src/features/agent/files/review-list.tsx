import type { GitReviewFile } from "@omnibuddy/contracts";
import { ChevronDown, ChevronRight, Ellipsis } from "lucide-react";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { userFacingError } from "@/lib/user-facing-error";
import { ChangeFileName, ChangeStats, DiffLines, diffLineHeight } from "./diff-view";
import type { FilePanelProps } from "./file-panel";
import { selectFile, type ReviewSelection } from "./file-panel-state";
import { fileManagerAction, FileMenuItems } from "./file-tree-row";
import type { LoadPatch } from "./review-data";

const headerHeight = 36;
const notices = {
  binary: "二进制文件，无法显示文本差异。",
  "too-large": "变更过大，已跳过预览。",
  protected: "受保护的文件，已隐藏内容。",
  unavailable: "无法预览此文件的文本差异。",
};

type FileProps = {
  file: GitReviewFile;
  index: number;
  id: string;
  load: LoadPatch;
  height?: number;
  measure: (id: string, height: number) => void;
  first: number;
  last: number;
};

function Patch({ file, index, load, id, height, measure, first, last }: FileProps) {
  const body = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ load: LoadPatch; file?: GitReviewFile }>();
  const [retry, setRetry] = useState(0);
  useLayoutEffect(() => {
    if (file.preview) return;
    let active = true;
    void load(index).then((detail) => {
      if (active) setResult({ load, file: detail });
    }, (error) => {
      if (!active) return;
      setResult({ load });
      toast.error(userFacingError(error, "无法读取文件差异。"), { id: "review-patch" });
    });
    return () => { active = false; };
  }, [file, index, load, retry]);
  const loaded = file.preview || result?.load === load;
  const detail = file.preview ? file : result?.file;
  useLayoutEffect(() => {
    const element = body.current;
    if (!loaded || !element) return;
    const update = () => measure(id, element.offsetHeight);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [loaded, detail, id, measure]);

  if (!loaded) return <div style={{ height: height || 36 }} className="border-b border-foreground/15 px-3 py-2 text-sm text-muted-foreground">正在读取差异…</div>;
  return (
    <div ref={body} className="review-diff border-b border-foreground/15">
      {!detail ? <button type="button" className="corner-squircle m-1 rounded-lg px-2 py-1 text-xs hover:bg-muted"
        onClick={() => { setResult(undefined); setRetry(retry + 1); }}>重新读取</button>
        : detail.preview ? <div className="px-3 py-2 text-xs text-muted-foreground">
          {detail.kind === "conflict" ? "文件存在合并冲突。" : notices[detail.preview]}
        </div> : <>
          {file.countsMissing && <div className="h-5 px-3"><ChangeStats files={[detail]} panel /></div>}
          <DiffLines file={detail} first={first} last={last} />
        </>}
    </div>
  );
}

const ReviewFile = memo(function ReviewFile({ browser, removed, fragment, toggle, ...props }: FileProps & {
  browser: FilePanelProps;
  removed: boolean;
  fragment?: number;
  toggle: (id: string, index: number) => void;
}) {
  const { file, id, index, height } = props;
  const open = height !== undefined;
  const Chevron = open ? ChevronDown : ChevronRight;
  const onOpen = removed || file.kind === "deleted" || file.preview === "protected"
    ? undefined : () => selectFile(browser.store, { path: file.path });
  const location = onOpen && (fileManagerAction(browser, file.path) ?? {
    label: "在目录树中定位",
    onClick() {
      onOpen();
      browser.store.setState({ showTree: true, compactPreview: false });
    },
  });
  const menu = { cwd: browser.cwd, path: file.path, action: "打开当前文件", onOpen, location };
  return (
    <section>
      <div className="sticky top-0 z-1 bg-background" style={{ height: headerHeight }}>
        <ContextMenu>
          <ContextMenuTrigger className="flex h-full items-center pr-3 hover:bg-muted has-aria-expanded:bg-muted data-popup-open:bg-muted">
            <TooltipTrigger type="button" aria-expanded={open} onClick={() => toggle(id, index)}
              payload={file.oldPath ? file.oldPath + " → " + file.path : file.path}
              className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left text-sm focus-visible:inset-ring">
              <Chevron className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <ChangeFileName file={file} fragment={fragment} panel />
              {file.preview === "binary" ? <span className="shrink-0 text-muted-foreground">二进制</span>
                : !file.countsMissing && <ChangeStats files={[file]} panel />}
            </TooltipTrigger>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" size="icon-sm" variant="ghost"
                className="corner-squircle rounded-lg text-muted-foreground transition-none hover:bg-background aria-expanded:bg-background"
                aria-label={file.path + " 更多操作"} title="更多操作" />}>
                <Ellipsis aria-hidden />
              </DropdownMenuTrigger>
              <FileMenuItems {...menu} dropdown />
            </DropdownMenu>
          </ContextMenuTrigger>
          <FileMenuItems {...menu} />
        </ContextMenu>
      </div>
      {open && <Patch {...props} />}
    </section>
  );
});

// Find the first file whose bottom edge intersects the rendering window.
function fileAt(offsets: Float64Array, position: number) {
  let low = 0, high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid + 1] <= position) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function ReviewList({ browser, files, load, target, undone, discontinuous }: {
  browser: FilePanelProps;
  files: GitReviewFile[];
  load: LoadPatch;
  target?: ReviewSelection["target"];
  undone?: boolean;
  discontinuous?: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<ReviewSelection["target"]>();
  const [range, setRange] = useState({ top: 0, bottom: 960 });
  // Keep expanded heights outside the rendered window. File headers stay sticky
  // inside their own section, with one vertical scroller for the whole review.
  const [opened, setOpened] = useState(() => new Map<string, number>());
  const keys = useMemo(() => files.map((file, index) => discontinuous ? String(index) : file.kind + "/" + file.path),
    [files, discontinuous]);
  const offsets = useMemo(() => {
    const result = new Float64Array(files.length + 1);
    for (const [i, key] of keys.entries()) {
      result[i + 1] = result[i] + headerHeight + (opened.has(key) ? opened.get(key) || 36 : 0);
    }
    return result;
  }, [keys, files, opened]);

  const measure = useCallback((key: string, height: number) => {
    setOpened((previous) => {
      if (!height || !previous.has(key) || previous.get(key) === height) return previous;
      return new Map(previous).set(key, height);
    });
  }, []);
  const updateRange = useCallback(() => {
    const element = viewport.current!;
    const top = Math.max(0, Math.floor(element.scrollTop / 120) * 120 - 240);
    const bottom = Math.ceil((element.scrollTop + element.clientHeight) / 120) * 120 + 240;
    setRange((prev) => prev.top === top && prev.bottom === bottom ? prev : { top, bottom });
  }, []);
  useLayoutEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(updateRange);
    observer.observe(element);
    element.addEventListener("scroll", updateRange);
    updateRange();
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", updateRange);
    };
  }, [updateRange]);

  const toggle = useCallback((key: string, index: number) => {
    const element = viewport.current!;
    if (opened.has(key) && element.scrollTop > offsets[index]) element.scrollTop = offsets[index];
    const next = new Map(opened);
    if (!next.delete(key)) next.set(key, 0);
    setOpened(next);
    setJump(undefined);
  }, [opened, offsets]);

  useLayoutEffect(() => setJump(target), [target]);
  useLayoutEffect(() => {
    if (!jump || !keys[jump.index]) return;
    const key = keys[jump.index];
    if (!opened.has(key)) setOpened((previous) => new Map(previous).set(key, 0));
    // Keep the requested header in view until its patch has been measured.
    viewport.current!.scrollTop = offsets[jump.index];
    if (opened.get(key)) setJump(undefined);
    updateRange();
  }, [jump, keys, offsets, opened, updateRange]);

  const start = fileAt(offsets, range.top);
  const end = Math.min(files.length, fileAt(offsets, range.bottom) + 1);
  const visible = [];
  for (let index = start; index < end; index++) {
    const file = files[index], id = keys[index];
    const top = offsets[index] + headerHeight;
    const height = opened.get(id);
    visible.push(<ReviewFile key={id} id={id} index={index} file={file} browser={browser} height={height}
      load={load} toggle={toggle} measure={measure} removed={!!undone && file.kind === "added"}
      fragment={discontinuous ? index + 1 : undefined}
      first={height ? Math.max(0, Math.floor((range.top - top) / diffLineHeight)) : 0}
      last={height ? Math.ceil((range.bottom - top) / diffLineHeight) : 64} />);
  }
  return (
    <ScrollArea
      viewportRef={viewport}
      className="min-h-0 min-w-0 flex-1 *:data-[orientation=vertical]:z-2"
      viewportClassName="overscroll-contain transition-none [overflow-anchor:none]"
      contentProps={{ style: { minWidth: 0 } }}
    >
      <div style={{ paddingTop: offsets[start], paddingBottom: offsets[files.length] - offsets[end] }}>
        {visible}
      </div>
    </ScrollArea>
  );
}
