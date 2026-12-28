import { ChevronDown, ChevronUp, Hash, Search, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { useFindInputKeyDown, useTextSearch } from "../use-text-search";
import { FileAction } from "./file-panel-controls";
import { parseFileLines } from "./file-reference";
import { updateFileView, type FileFinder, type FilePanelStore } from "./file-panel-state";

function reveal(viewport: HTMLElement, range: Range) {
  const box = viewport.getBoundingClientRect();
  const match = range.getBoundingClientRect();
  viewport.scrollTop += match.top - box.top - (box.height - match.height) / 2;
  const gutter = viewport.querySelector<HTMLElement>("[data-line-numbers]")?.offsetWidth ?? 0;
  if (match.left < box.left + gutter || match.right > box.right) {
    viewport.scrollLeft += match.left - box.left - gutter - 12;
  }
}

export function FileFindBar({ finder, viewport, text, store, onOpen, onClose }: {
  finder: FileFinder;
  viewport: RefObject<HTMLDivElement | null>;
  text: string;
  store: FilePanelStore;
  onOpen: (mode: FileFinder["mode"]) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [line, setLine] = useState("");
  const jump = finder.mode === "line";
  const total = useMemo(() => jump ? 1 + (text.match(/\r\n?|\n/g)?.length ?? 0) : 0, [jump, text]);
  const { count, current, move, hasMore } = useTextSearch("file", jump ? "" : query,
    () => viewport.current,
    (range) => { if (viewport.current) reveal(viewport.current, range); },
  );

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [finder]);

  function submit(direction: number) {
    input.current?.focus();
    if (!jump) return move(direction);
    const lines = parseFileLines(line.trim(), total);
    if (!lines) {
      toast.error("请输入 1 到 " + total + " 之间的行号", { id: "file-line" });
      input.current?.select();
      return;
    }
    updateFileView(store, { previewMode: "source", lines });
    onClose();
  }
  const onKeyDown = useFindInputKeyDown(submit);

  return (
    <div role="search" aria-label="当前文件" className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border/70 px-1 text-xs">
      <FileAction icon={jump ? Search : Hash} label={jump ? "搜索文件内容" : "跳转到行"}
        shortcut={jump ? "file.search" : "file.goToLine"} onClick={() => onOpen(jump ? "find" : "line")} />
      <input
        ref={input}
        aria-label={jump ? "跳转到行" : "搜索文件内容"}
        placeholder={jump ? "行号，如 3,8-10" : "搜索文件内容"}
        className="min-w-0 flex-1 bg-transparent px-1 outline-none placeholder:text-muted-foreground"
        value={jump ? line : query}
        onChange={(event) => (jump ? setLine : setQuery)(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <span className="px-1 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums" aria-live="polite">
        {jump ? "1–" + total : query && (count ? (current + 1) + "/" + count + (hasMore ? "+" : "") : "无匹配")}
      </span>
      {jump ? (
        <button type="button" className="px-1.5 text-blue-600 dark:text-blue-400" onClick={() => submit(1)}>跳转</button>
      ) : (
        <>
          <FileAction icon={ChevronUp} label="上一个匹配项" shortcut="find.previous" disabled={!count} onClick={() => submit(-1)} />
          <FileAction icon={ChevronDown} label="下一个匹配项" shortcut="find.next" disabled={!count} onClick={() => submit(1)} />
        </>
      )}
      <FileAction icon={X} label="关闭文件查找" shortcut="file.closeSearch" onClick={onClose} />
    </div>
  );
}
