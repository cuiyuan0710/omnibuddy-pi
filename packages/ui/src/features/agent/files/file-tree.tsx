import type { WorkspaceFileEntry, WorkspaceFileSearch, WorkspaceGitEntry } from "@omnibuddy/contracts";
import { GitCommitVertical, Search, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import { AppIcon } from "@/components/app/app-icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { FileAction, fileReadError } from "./file-panel-controls";
import { activeFileTab, applyFileChange, locateDirectory, parentDirectories, selectFile, toggleDirectory, type FileBrowserProps } from "./file-panel-state";
import { flattenTree, gitTree, type DirectoryData, type TreeRow } from "./file-tree-model";
import { FileTreeRow } from "./file-tree-row";

type TreeProps = FileBrowserProps & { cwd?: string };

function WatchDirectory({ directory, ...browser }: FileBrowserProps & { directory: string }) {
  useDirectoryWatch(browser, directory);
  return null;
}

export function useDirectoryWatch({ controls, scope, store }: FileBrowserProps, directory: string, revision?: number, setOnline?: (value: boolean) => void) {
  useEffect(() => controls.watchDirectory?.(scope, directory, (change) => {
    if (change.kind === "changed") applyFileChange(store, directory, change);
    else if (change.kind === "connection") {
      setOnline?.(change.online);
      if (!change.online) toast.error("SSH 连接已断开，请重新连接后查看文件", { id: "file-ssh" });
      else toast.dismiss("file-ssh");
    } else {
      setOnline?.(true);
      toast.error("文件自动刷新不可用，请手动刷新", { id: "file-watch-error", description: directory });
    }
  }), [controls, scope, store, directory, revision, setOnline]);
}

// Directory lifetimes follow expansion, independently of the rendered window.
const DirectoryLoader = memo(function DirectoryLoader({ path, controls, scope, store, update }: FileBrowserProps & {
  path: string;
  update: (key: string, entries: WorkspaceFileEntry[] | null | undefined) => void;
}) {
  const key = store.getState().pathKey(path);
  const revision = useStore(store, (state) => state.revision);
  const change = useStore(store, (state) => state.directoryRevisions.get(key));
  useEffect(() => () => update(key, undefined), [key, update]);
  useEffect(() => {
    let active = true;
    let dismiss: (() => void) | undefined;
    void controls.listDirectory(scope, path).then((entries) => {
      if (!active) return;
      update(key, entries);
      if (!entries && !path) dismiss = fileReadError(store, "无法读取目录", "请检查工作目录是否可访问。");
    }, (reason) => {
      if (!active) return;
      update(key, null);
      dismiss = fileReadError(store, "无法读取目录", path || "请检查工作目录是否可访问。", reason);
    });
    return () => { active = false; dismiss?.(); };
  }, [controls, scope, path, key, store, revision, change, update]);
  return null;
});

export function useGitRevision(store: FileBrowserProps["store"]) {
  useEffect(() => {
    // Staging or committing elsewhere may only touch the repository metadata.
    const refresh = () => store.setState((state) => ({
      gitRevision: state.gitRevision + 1,
      searchRevision: state.searchRevision + (state.changedOnly ? 1 : 0),
    }));
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [store]);
  return useStore(store, (state) => state.gitRevision);
}

function useGitTree({ controls, scope, store }: FileBrowserProps) {
  const revision = useGitRevision(store);
  const [changes, setChanges] = useState<WorkspaceGitEntry[] | null>();
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void controls.gitStatus(scope).then((entries) => {
        if (!active) return;
        setChanges(entries);
        if (!entries) store.setState({ changedOnly: false });
      }, () => {
        if (!active) return;
        setChanges(null);
        store.setState({ changedOnly: false });
      });
    }, revision ? 180 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [controls, scope, store, revision]);
  const git = useMemo(() => gitTree(changes ?? [], store.getState().pathKey), [changes, store]);
  return { git, available: !!changes };
}

function useFileSearch({ controls, scope, store }: FileBrowserProps, query: string, changedOnly: boolean) {
  const revision = useStore(store, (state) => state.searchRevision);
  const indexedRevision = useRef(0);
  const [result, setResult] = useState<{ query: string; changedOnly: boolean; data: WorkspaceFileSearch | null }>();
  useEffect(() => {
    if (!query) return;
    let active = true;
    let dismiss: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      const refresh = indexedRevision.current !== revision;
      indexedRevision.current = revision;
      void controls.searchFiles(scope, query, { refresh, changedOnly }).then((data) => {
        if (active) setResult({ query, changedOnly, data });
      }, (reason) => {
        if (!active) return;
        setResult({ query, changedOnly, data: null });
        dismiss = fileReadError(store, "搜索文件失败", "请检查工作目录是否可访问。", reason);
      });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); dismiss?.(); };
  }, [controls, scope, store, query, changedOnly, revision]);
  return result?.query === query && result.changedOnly === changedOnly ? result.data : undefined;
}

export const FileTree = memo(function FileTree(props: TreeProps) {
  const { store, controls, scope } = props;
  const { pathKey } = store.getState();
  const input = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const query = useStore(store, (state) => state.query);
  const search = query.trim();
  const expanded = useStore(store, (state) => state.expandedPaths);
  const changedOnly = useStore(store, (state) => state.changedOnly);
  const selected = useStore(store, (state) => pathKey(activeFileTab(state).path ?? ""));
  const position = useStore(store, (state) => search ? state.resultScroll : state.treeScroll);
  const focusFileSearch = useStore(store, (state) => state.focusFileSearch);
  useLayoutEffect(() => {
    if (!focusFileSearch) return;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
    store.setState({ focusFileSearch: false });
  }, [focusFileSearch, store]);

  const [data, setData] = useState<DirectoryData>(() => new Map());
  const update = useCallback((key: string, entries: WorkspaceFileEntry[] | null | undefined) => {
    setData((previous) => {
      if (previous.get(key) === entries) return previous;
      const next = new Map(previous);
      if (entries === undefined) next.delete(key);
      else next.set(key, entries);
      return next;
    });
  }, []);
  const { git, available } = useGitTree(props);
  const result = useFileSearch(props, search, changedOnly);
  const listing = useMemo(() => flattenTree(data, git, expanded, pathKey, changedOnly), [data, git, expanded, pathKey, changedOnly]);
  const rows = useMemo<TreeRow[]>(() => !search ? listing.rows : (result?.files ?? []).map((entry) => {
    const key = pathKey(entry.path);
    const status = git.marks.get(key);
    return { entry, key, status, depth: 0, missing: status === "D" && entry.kind === "file" };
  }), [search, listing, result, git, pathKey]);
  const selectedIndex = useMemo(() => selected ? rows.findIndex((row) => row.key === selected) : -1, [selected, rows]);
  const rowHeight = search ? 44 : 28;
  const [windowRows, setWindowRows] = useState({ start: 0, end: 32 });
  const [focus, setFocus] = useState<number>();
  const [focused, setFocused] = useState<number>();
  const revision = useStore(store, (state) => state.revision);
  // Only physical directories get watchers. Keep the open file covered when
  // the user collapses a parent or hides unchanged files.
  const watched = useMemo(() => new Set([...listing.load.slice(1).map(pathKey), ...parentDirectories(selected)]), [listing.load, pathKey, selected]);
  const visible = [];
  for (let i = windowRows.start; i < Math.min(rows.length, windowRows.end); i++) visible.push(i);
  // Keep at most one extra row mounted so wheel scrolling doesn't drop focus.
  if (focused !== undefined && rows[focused] && (focused < windowRows.start || focused >= windowRows.end)) visible.push(focused);

  // Measure the actual ScrollArea viewport. Scroll offsets belong to each view,
  // including when a narrow panel temporarily hides the entire directory tree.
  useLayoutEffect(() => {
    const element = viewport.current!;
    function measure() {
      if (!element.clientHeight) return;
      const start = Math.max(0, Math.floor(element.scrollTop / rowHeight) - 10);
      const end = Math.ceil((element.scrollTop + element.clientHeight) / rowHeight) + 10;
      setWindowRows((prev) => prev.start === start && prev.end === end ? prev : { start, end });
    }
    function restore() {
      if (!element.clientHeight) return;
      if (position.reveal) {
        const index = rows.findIndex((row) => row.key === position.reveal);
        if (index !== -1) {
          element.scrollTop = index * rowHeight - element.clientHeight / 3;
          position.top = element.scrollTop;
          position.reveal = undefined;
        }
      } else element.scrollTop = position.top;
      measure();
    }
    function scroll() {
      if (!element.clientHeight) return;
      position.top = element.scrollTop;
      measure();
    }
    const observer = new ResizeObserver(restore);
    observer.observe(element);
    restore();
    element.addEventListener("scroll", scroll);
    return () => { observer.disconnect(); element.removeEventListener("scroll", scroll); };
  }, [position, rows, rowHeight]);

  // Home/End and parent jumps can target a row that isn't mounted yet.
  useLayoutEffect(() => {
    if (focus === undefined) return;
    const element = viewport.current!;
    const top = focus * rowHeight;
    if (element.scrollTop > top) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + element.clientHeight) element.scrollTop = top + rowHeight - element.clientHeight;
    const button = element.querySelector<HTMLButtonElement>('[data-row="' + focus + '"]');
    if (button) {
      button.focus({ preventScroll: true });
      setFocus(undefined);
    } else if (focus >= rows.length) setFocus(undefined);
  }, [focus, windowRows, rows, rowHeight]);

  function changeQuery(value: string) {
    store.setState({ query: value, resultScroll: { top: 0 } });
  }
  const open = useCallback((row: TreeRow) => {
    if (row.entry.kind === "directory") {
      if (search) locateDirectory(store, row.entry.path);
      else toggleDirectory(store, row.entry.path);
    } else if (!row.missing) selectFile(store, row.entry.path);
  }, [search, store]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const index = Number((event.target as HTMLElement).closest<HTMLElement>("[data-row]")?.dataset.row);
    const row = rows[index];
    if (!row) return;
    switch (event.key) {
      case "ArrowDown": setFocus(Math.min(rows.length - 1, index + 1)); break;
      case "ArrowUp": if (index) setFocus(index - 1); else input.current?.focus(); break;
      case "Home": setFocus(0); break;
      case "End": setFocus(rows.length - 1); break;
      case "ArrowRight":
        if (row.entry.kind === "directory" && !row.expanded) open(row);
        else if (rows[index + 1]?.depth > row.depth) setFocus(index + 1);
        break;
      case "ArrowLeft":
        if (row.expanded) open(row);
        else if (row.depth) {
          for (let parent = index - 1; parent >= 0; parent--) {
            if (rows[parent].depth < row.depth) { setFocus(parent); break; }
          }
        }
        break;
      case "Escape": if (query) changeQuery(""); input.current?.focus(); break;
      default: return;
    }
    event.preventDefault();
  }

  const loaded = search ? result : data.get("");
  const empty = loaded === undefined ? (search ? "正在搜索…" : "正在读取…")
    : loaded === null ? "" : search ? "没有匹配的文件或目录" : changedOnly ? "没有可显示的变更" : "此目录为空";
  return (
    <>
      {controls.watchDirectory && [...watched].map((directory) => (
        <WatchDirectory key={revision + ":" + directory} controls={controls} store={store} scope={scope} directory={directory} />
      ))}
      {listing.load.map((path) => <DirectoryLoader key={path} path={path} update={update} controls={controls} scope={scope} store={store} />)}
      <div className="m-2 flex shrink-0 items-center gap-1">
        <div className="corner-squircle flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-xl bg-muted/60 pr-1 pl-2.5 focus-within:ring-1 focus-within:ring-ring">
          <AppIcon icon={Search} className="size-3.5 text-muted-foreground" aria-hidden />
          <input
            ref={input}
            aria-label="搜索文件、目录或路径"
            placeholder="搜索文件或路径"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && query) { event.preventDefault(); changeQuery(""); }
              if (!rows.length) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp" || (event.key === "Enter" && search)) {
                event.preventDefault();
                if (event.key === "Enter") open(rows[0]);
                else setFocus(event.key === "ArrowDown" ? 0 : rows.length - 1);
              }
            }}
          />
          {query && <FileAction icon={X} label="清空文件搜索" onClick={() => { changeQuery(""); input.current?.focus(); }} />}
        </div>
        {available && (
          <FileAction icon={GitCommitVertical} label={changedOnly ? "显示全部文件" : "仅显示 Git 变更"} pressed={changedOnly}
            onClick={() => store.setState({ changedOnly: !changedOnly, treeScroll: { top: 0 }, resultScroll: { top: 0 } })} />
        )}
      </div>
      {search && result && <p className="shrink-0 px-4 py-1 text-[11px] text-muted-foreground" aria-live="polite">
        {result.hasMore ? "仅显示前 " + result.files.length + " 个结果" : result.files.length + " 个结果"}
      </p>}
      <div
        role="tree"
        aria-label={search ? "文件搜索结果" : "工作区文件"}
        tabIndex={focused !== undefined && rows[focused] ? -1 : 0}
        className="flex min-h-0 flex-1 flex-col outline-none"
        onKeyDown={navigate}
        onFocus={(event) => {
          const index = (event.target as HTMLElement).closest<HTMLElement>("[data-row]")?.dataset.row;
          if (index !== undefined) setFocused(Number(index));
          if (event.currentTarget === event.target && rows.length) setFocus(Math.max(0, selectedIndex));
        }}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}
      >
        <ScrollArea
          viewportRef={viewport}
          className="min-h-0 min-w-0 flex-1 *:data-[orientation=vertical]:mr-1"
          viewportClassName="overscroll-contain"
          contentProps={{ style: { minWidth: 0 } }}
        >
          {!rows.length && <p className="px-4 py-2 text-xs text-muted-foreground">{empty}</p>}
          <div className="relative" style={{ height: rows.length * rowHeight + 8 }}>
            {visible.map((index) => {
              const row = rows[index];
              return (
                <div key={row.key} className="absolute inset-x-0 pr-3.5 pl-1.5" style={{ top: index * rowHeight, height: rowHeight }}>
                  <FileTreeRow controls={controls} scope={scope} cwd={props.cwd} row={row} index={index}
                    search={!!search} selected={row.key === selected} onOpen={open} />
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </div>
    </>
  );
});
