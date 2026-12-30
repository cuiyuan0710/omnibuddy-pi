import type {
  GitReviewRequest, HostPlatform, WorkspaceFileChange, WorkspaceFileControls, WorkspaceFilePreview, WorkspaceFileScope,
} from "@omnibuddy/contracts";
import { nanoid } from "nanoid";
import { createStore } from "zustand";
import type { FileLineRange, FileReference } from "./file-reference";

export type FilePreviewMode = "rendered" | "source";
export const DEFAULT_FILE_FONT_SIZE = 13;
export type FileFinder = { mode: "find" | "line" };
export type FilePreviewInfo = {
  path: string;
  kind: WorkspaceFilePreview["kind"];
  format?: Extract<WorkspaceFilePreview, { kind: "text" }>["format"];
};

// Each link click creates a fresh position. Consume its reveal request once,
// then keep saving ordinary scroll offsets without rerendering the transcript.
export type FileScrollPosition = {
  top: number;
  left: number;
  reveal?: "line" | { heading: string };
  mediaTime?: number;
  zoom?: number | "auto" | "fit";
  page?: number;
  sheet?: string;
};

export type ReviewSelection = {
  source: "turn" | GitReviewRequest["source"];
  /** A specific reply stays selected. Omit to follow the latest turn with file changes. */
  runId?: string;
  /** Index within the recorded turn. The same path can have several independent patches. */
  target?: { index: number };
};

export interface FileTab {
  id: string;
  view: "create" | "files" | "review";
  review?: ReviewSelection;
  path?: string;
  previewMode: FilePreviewMode;
  wrapLines: boolean;
  scroll: FileScrollPosition;
  lines?: FileLineRange[];
}

function createTab(path?: string): FileTab {
  return { id: nanoid(), view: path ? "files" : "create", path, previewMode: "rendered", wrapLines: false, scroll: { top: 0, left: 0 } };
}

export type TreePosition = { top: number; reveal?: string };

interface FilePanelState {
  pathKey: (path: string) => string;
  open: boolean;
  width: number;
  treeWidth: number;
  revision: number;
  previewRevision: number;
  searchRevision: number;
  directoryRevisions: Map<string, number>;
  tabs: FileTab[];
  activeTabId: string;
  recentlyClosed: FileTab[];
  expandedPaths: Set<string>;
  query: string;
  focusFileSearch: boolean;
  treeScroll: TreePosition;
  resultScroll: TreePosition;
  changedOnly: boolean;
  gitRevision: number;
  fontSize: number;
  previewInfo?: FilePreviewInfo;
  finder?: FileFinder;
  showTree: boolean;
  compactPreview: boolean;
}

export function activeFileTab(state: FilePanelState) {
  return state.tabs.find((tab) => tab.id === state.activeTabId)!;
}

// Kept with the recent conversation view. Scrolling and typing here should not
// re-render the chat, and file contents should not outlive the open panel.
export function createFilePanelStore(platform?: HostPlatform) {
  const initial = createTab();
  return createStore<FilePanelState>(() => ({
    pathKey: (path) => platform === "win32" ? path.toLowerCase() : path,
    open: false,
    width: 384,
    treeWidth: 220,
    revision: 0,
    previewRevision: 0,
    searchRevision: 0,
    directoryRevisions: new Map(),
    tabs: [initial],
    activeTabId: initial.id,
    recentlyClosed: [],
    expandedPaths: new Set(),
    query: "",
    focusFileSearch: false,
    treeScroll: { top: 0 },
    resultScroll: { top: 0 },
    changedOnly: false,
    gitRevision: 0,
    fontSize: DEFAULT_FILE_FONT_SIZE,
    showTree: true,
    compactPreview: false,
  }));
}

export type FilePanelStore = ReturnType<typeof createFilePanelStore>;

export type FileBrowserProps = {
  controls: WorkspaceFileControls;
  scope: WorkspaceFileScope;
  store: FilePanelStore;
};

export function refreshFiles(store: FilePanelStore) {
  store.setState((state) => ({
    revision: state.revision + 1,
    previewRevision: state.previewRevision + 1,
    searchRevision: state.searchRevision + 1,
    gitRevision: state.gitRevision + 1,
    directoryRevisions: new Map(),
  }));
}

// Cloud hosts use the turn boundary to invalidate visible content. Even with
// directory watches, a filename search spans subtrees outside the watched set.
export function refreshAfterRun(store: FilePanelStore, watching: boolean) {
  const state = store.getState();
  if (!state.open) return;
  if (!watching) refreshFiles(store);
  else store.setState({ searchRevision: state.searchRevision + 1, gitRevision: state.gitRevision + 1 });
}

export function applyFileChange(store: FilePanelStore, directory: string, change: Extract<WorkspaceFileChange, { kind: "changed" }>) {
  const state = store.getState();
  const path = state.pathKey(activeFileTab(state).path ?? "");
  const key = state.pathKey(directory);
  const prefix = key && key + "/";
  const previewChanged = path !== "" && path.startsWith(prefix) && (!change.names.length || change.names.some((name) => {
    const changed = prefix + state.pathKey(name);
    return path === changed || (change.listingChanged && path.startsWith(changed + "/"));
  }));
  const refreshSearch = change.listingChanged || change.names.includes(".gitignore") || state.changedOnly;
  const directoryRevisions = change.listingChanged ? new Map(state.directoryRevisions) : state.directoryRevisions;
  if (change.listingChanged) directoryRevisions.set(key, (directoryRevisions.get(key) ?? 0) + 1);
  store.setState({
    directoryRevisions,
    previewRevision: state.previewRevision + (previewChanged ? 1 : 0),
    searchRevision: state.searchRevision + (refreshSearch ? 1 : 0),
    gitRevision: state.gitRevision + 1,
  });
}

export function parentDirectories(path: string) {
  const parents: string[] = [];
  for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
    parents.push(path.slice(0, slash));
  }
  return parents;
}

export function locateDirectory(store: FilePanelStore, path: string) {
  const { pathKey, expandedPaths } = store.getState();
  const key = pathKey(path);
  store.setState({
    query: "",
    expandedPaths: new Set([...expandedPaths, ...parentDirectories(key), key]),
    treeScroll: { top: 0, reveal: key },
  });
}

export function toggleDirectory(store: FilePanelStore, path: string) {
  const state = store.getState();
  const key = state.pathKey(path);
  const expandedPaths = new Set(state.expandedPaths);
  if (!expandedPaths.delete(key)) expandedPaths.add(key);
  store.setState({ expandedPaths });
}

function activate(state: FilePanelState, tab: FileTab) {
  const active = { activeTabId: tab.id, finder: undefined, focusFileSearch: false };
  const treeScroll = state.treeScroll.reveal && !tab.path ? { top: 0 } : state.treeScroll;
  if (!tab.path) return { ...active, compactPreview: false, previewInfo: undefined, treeScroll };
  const expandedPaths = new Set([...state.expandedPaths, ...parentDirectories(state.pathKey(tab.path))]);
  return {
    ...active,
    compactPreview: true,
    expandedPaths,
    previewInfo: state.activeTabId === tab.id ? state.previewInfo : undefined,
  };
}

export function activateFileTab(store: FilePanelStore, tab: FileTab) {
  store.setState((state) => activate(state, tab));
}

export function openPanelTab(store: FilePanelStore, view: FileTab["view"], review?: ReviewSelection) {
  const state = store.getState();
  const current = activeFileTab(state);
  // Only the + button needs a fresh tab. Reopening the panel or picking a file can reuse an empty one.
  const newTab = state.open && view === "create";
  const reusable = (tab: FileTab) => !tab.path && tab.view !== "review";
  const reviewTab = view === "review" ? state.tabs.find((tab) => tab.view === "review") : undefined;
  const empty = newTab ? undefined : reviewTab ?? (reusable(current) ? current : state.tabs.find(reusable));
  const tab = { ...(empty ?? createTab()), view, review };
  const tabs = empty ? state.tabs.map((item) => item === empty ? tab : item) : [...state.tabs, tab];
  store.setState({ open: true, tabs, ...activate(state, tab), focusFileSearch: view === "files" });
}

export function selectFile(store: FilePanelStore, target: string | FileReference) {
  const path = typeof target === "string" ? target : target.path;
  const state = store.getState();
  const current = activeFileTab(state);
  const key = state.pathKey(path);
  const matches = (tab: FileTab) => tab.path && state.pathKey(tab.path) === key;
  const existing = state.tabs.find(matches);
  const tab = existing ?? state.recentlyClosed.find(matches) ?? createTab(path);
  const next: FileTab = typeof target === "string" ? tab : {
    ...tab,
    lines: target.lines,
    previewMode: target.lines ? "source" : target.heading ? "rendered" : tab.previewMode,
    scroll: { top: 0, left: 0, reveal: target.lines ? "line" : target.heading ? { heading: target.heading } : undefined },
  };
  // Consume a blank tab even if the chosen file is already open.
  let tabs = state.tabs;
  if (existing) {
    tabs = tabs.map((item) => item === existing ? next : item);
    if (!current.path && current.view !== "review") tabs = tabs.filter((item) => item !== current);
  } else if (!current.path && current.view !== "review") {
    tabs = tabs.map((item) => item === current ? next : item);
  } else {
    tabs = [...tabs, next];
  }
  store.setState({
    tabs,
    recentlyClosed: state.recentlyClosed.filter((item) => !matches(item)),
    ...activate(state, next),
    ...(typeof target !== "string" && {
      open: true,
      query: "",
      changedOnly: false,
      treeScroll: { top: 0, reveal: key },
    }),
  });
}

export function updateFileView(store: FilePanelStore, changes: Partial<Pick<FileTab, "previewMode" | "wrapLines" | "lines">>) {
  const scroll: FileScrollPosition | undefined = changes.previewMode || changes.lines
    ? { top: 0, left: 0, reveal: changes.lines ? "line" : undefined }
    : undefined;
  store.setState((state) => ({
    finder: changes.previewMode ? undefined : state.finder,
    tabs: state.tabs.map((tab) => tab.id === state.activeTabId
      ? { ...tab, ...changes, scroll: scroll ?? tab.scroll }
      : tab),
  }));
}

export function closeFileTabs(
  store: FilePanelStore,
  id: string,
  action: "current" | "others" | "all" | "missing" = "current",
) {
  const state = store.getState();
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  const tabs: FileTab[] = [];
  const closed: FileTab[] = [];
  for (const tab of state.tabs) {
    const close = action === "others" ? tab.id !== id : action === "all" || tab.id === id;
    if (!close) tabs.push(tab);
    else if (tab.path && action !== "missing") closed.push(tab);
  }
  const recentlyClosed = [...closed, ...state.recentlyClosed].slice(0, 10);
  if (!tabs.length) {
    const initial = createTab();
    const open = state.open && action === "missing";
    store.setState({ tabs: [initial], open, recentlyClosed, ...activate(state, initial) });
    return;
  }
  const next = tabs.find((tab) => tab.id === state.activeTabId) ?? tabs[Math.min(index, tabs.length - 1)];
  store.setState({ tabs, recentlyClosed, ...(next.id !== state.activeTabId && activate(state, next)) });
}

export function moveFileTab(store: FilePanelStore, id: string, target: string) {
  const tabs = [...store.getState().tabs];
  const from = tabs.findIndex((tab) => tab.id === id);
  const to = tabs.findIndex((tab) => tab.id === target);
  if (from < 0 || to < 0 || from === to) return;
  const [tab] = tabs.splice(from, 1);
  tabs.splice(to, 0, tab);
  store.setState({ tabs });
}
