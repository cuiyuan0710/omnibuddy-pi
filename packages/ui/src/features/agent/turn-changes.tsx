import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Redo2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import type {
  ChangeAction, ChangePreviewFile, ConversationControls, ConversationHistoryItem, ConversationRun, ConversationSummary, FileChangeDiff, RunChanges,
} from "@omnibuddy/contracts";
import { AppIcon } from "@/components/app/app-icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { userFacingError } from "@/lib/user-facing-error";
import { ChangePreviewDialog } from "./change-preview-dialog";
import type { FilePanelProps } from "./files/file-panel";
import { FileAction, FileTooltips } from "./files/file-panel-controls";
import { openPanelTab, refreshFiles, selectFile, type FilePanelStore, type ReviewSelection } from "./files/file-panel-state";
import { ChangeFileName, ChangeStats, DiffLines } from "./files/diff-view";
import { ReviewIcon, ReviewTotals } from "./files/review-controls";
import { ReviewList } from "./files/review-list";
import { FoldScrollContext } from "./history-content";
import { isConversationRun } from "./transcript";

type Access = {
  read(runId: string, toolId?: string): Promise<FileChangeDiff[]>;
  apply(runId: string, action: ChangeAction): Promise<void>;
  preview(runId: string, action: ChangeAction): Promise<ChangePreviewFile[]>;
  store: FilePanelStore;
  busy: boolean;
};

const ChangesContext = createContext<Access | undefined>(undefined);
const ReviewHistory = createContext<ConversationHistoryItem[]>([]);
export const ToolRunId = createContext("");

export type ReviewTurn = ConversationRun & { changes: RunChanges };

// Streaming text updates replace the transcript array without changing the reviewed turns.
export function useReviewTurns() {
  const history = useContext(ReviewHistory);
  const select = useShallow((items: ConversationHistoryItem[]) =>
    items.filter((item): item is ReviewTurn => isConversationRun(item) && !!item.changes?.files.length).reverse());
  return select(history);
}

export function ChangesProvider({ controls, session, hostId, store, history, disabled, onApplied, children }: {
  controls?: ConversationControls;
  session?: ConversationSummary;
  hostId?: string;
  store: FilePanelStore;
  history: ConversationHistoryItem[];
  disabled: boolean;
  onApplied: (runId: string, state: RunChanges["state"]) => void;
  children: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const id = session?.id, cwd = session?.cwd;
  const read = useCallback(async (runId: string, toolId?: string) => {
    if (!controls || !id || !cwd) return [];
    return controls.readChanges(id, cwd, runId, toolId, hostId);
  }, [controls, id, cwd, hostId]);
  const preview = useCallback(async (runId: string, action: ChangeAction) => {
    if (!controls || !id || !cwd) throw new Error("会话已不可用。");
    return controls.previewChanges(id, cwd, runId, action, hostId);
  }, [controls, id, cwd, hostId]);
  const value = useMemo<Access | undefined>(() => {
    if (!id || !cwd || !controls) return;
    return {
      read, preview, store, busy: pending || disabled,
      async apply(runId, action) {
        setPending(true);
        try {
          const state = await controls.applyChanges(id, cwd, runId, action, hostId);
          onApplied(runId, state);
          refreshFiles(store);
          toast.success(action === "undo" ? "已撤销本轮更改" : "已重新应用本轮更改");
        } catch (error) {
          toast.error(userFacingError(error, "文件变更操作失败，请检查文件状态。"));
        } finally {
          setPending(false);
        }
      },
    };
  }, [id, cwd, controls, hostId, read, preview, pending, disabled, onApplied, store]);
  return <ChangesContext value={value}><ReviewHistory value={history}>{children}</ReviewHistory></ChangesContext>;
}

const actionStyle = "corner-squircle inline-flex shrink-0 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground enabled:hover:bg-muted/50 enabled:hover:text-primary dark:enabled:hover:bg-accent/30 disabled:opacity-50";

function ChangeActionButton({ runId, changes, panel }: { runId: string; changes: RunChanges; panel?: boolean }) {
  const access = useContext(ChangesContext);
  const [requested, setRequested] = useState<ChangeAction>();
  if (changes.state === "review-only") return <span className="shrink-0 px-2 text-xs text-muted-foreground" title="记录不完整或编辑之间有外部改动">仅供审查</span>;
  const undo = changes.state === "applied";
  const action = undo ? "undo" : "redo";
  const Icon = undo ? Undo2 : Redo2;
  const label = undo ? "撤销" : "重新应用";
  const description = "预览并" + label + "本轮记录的文件变更";
  const trigger = { disabled: !access || access.busy, "aria-haspopup": "dialog", onClick: () => setRequested(action) } as const;
  return <>
    {panel ? <FileAction icon={Icon} label={description} {...trigger} /> : (
      <button type="button" className={actionStyle} title={description} {...trigger}>
        <Icon className="size-3.5" aria-hidden />{label}
      </button>
    )}
    {access && requested === action && <ChangePreviewDialog runId={runId} action={action} preview={access.preview} busy={access.busy}
      close={() => setRequested(undefined)} confirm={() => {
        setRequested(undefined);
        void access.apply(runId, action);
      }} />}
  </>;
}

export function ChangeSummary({ runId, changes, panel }: { runId: string; changes: RunChanges; panel?: boolean }) {
  const access = useContext(ChangesContext);
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const onFoldOpen = useContext(FoldScrollContext);
  useLayoutEffect(() => {
    if (expanded && list.current) onFoldOpen(list.current);
  }, [expanded, onFoldOpen]);
  const { files, discontinuous, state } = changes;
  const pathKey = access?.store.getState().pathKey;
  const count = new Set(files.map((file) => pathKey?.(file.path) ?? file.path)).size;
  const stats = <>
    {discontinuous
      ? <span className="text-xs text-muted-foreground" title="两次编辑之间文件被外部操作修改，无法合并统计净增删行数。">独立修改片段</span>
      : <ChangeStats files={files} />}
    {state === "undone" && <span className="text-xs text-muted-foreground">已撤销</span>}
  </>;
  const action = <ChangeActionButton key={runId + state} runId={runId} changes={changes} panel={panel} />;
  if (panel) return <><ReviewTotals count={count}>{stats}</ReviewTotals>{action}</>;

  function review(index = 0) {
    if (access) openPanelTab(access.store, "review", { source: "turn", runId, target: { index } });
  }
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div className="corner-squircle w-full min-w-0 overflow-clip rounded-4xl border bg-background dark:bg-secondary">
      <div className="flex flex-wrap items-center gap-1 pr-2 hover:bg-muted/40 dark:hover:bg-accent/30">
        <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-3 pr-1.5 pl-4 text-left text-[13px] focus-visible:inset-ring"
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span>{count} 个文件{state !== "undone" && "已更改"}</span>
          {stats}
        </button>
        <button type="button" className={actionStyle} disabled={!access} title="审查本轮全部文件" onClick={() => review()}>
          <AppIcon icon={ReviewIcon} aria-hidden className="size-3.5" />审查
        </button>
        {action}
      </div>
      {expanded && <ScrollArea viewportRef={list} className="border-t"
        viewportClassName="h-auto max-h-72 overscroll-contain transition-none"
        contentProps={{ style: { minWidth: 0 } }}>
        {discontinuous && <p className="px-4 py-1.5 text-xs text-muted-foreground">编辑之间有外部改动，以下按片段列出，未合计增删行数。</p>}
        <FileTooltips>
          {files.map((file, index) => (
            <div key={index} className="flex items-center gap-1 bg-background pr-2 text-xs hover:bg-muted/50 dark:bg-card dark:not-first:inset-shadow-[0_1px_var(--border)] dark:hover:bg-accent">
              <TooltipTrigger render={<button type="button" disabled={!access} />} payload={file.path}
                className="flex h-8 min-w-0 flex-1 items-center gap-2 pr-2 pl-4 text-left focus-visible:inset-ring"
                aria-label={"审查 " + file.path} onClick={() => review(index)}>
                <ChangeFileName file={file} fragment={discontinuous ? index + 1 : undefined} />
                <ChangeStats files={[file]} />
              </TooltipTrigger>
              {!(state === "undone" && file.kind === "added") && (
                <TooltipTrigger render={<button type="button" disabled={!access} />} payload={file.path} className={actionStyle}
                  aria-label={"打开 " + file.path} onClick={() => access && selectFile(access.store, { path: file.path })}>打开</TooltipTrigger>
              )}
            </div>
          ))}
        </FileTooltips>
      </ScrollArea>}
    </div>
  );
}

export function ToolDiff({ id }: { id: string }) {
  const runId = useContext(ToolRunId);
  const read = useContext(ChangesContext)?.read;
  const [files, setFiles] = useState<FileChangeDiff[]>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!read || !runId) return;
    let active = true;
    setFiles(undefined);
    void read(runId, id).then((details) => {
      if (active) setFiles(details);
    }).catch((error) => {
      if (!active) return;
      toast.error(userFacingError(error, "文件变更读取失败。"));
      setFiles([]);
    });
    return () => { active = false; };
  }, [read, runId, id, retry]);
  if (!files) return <div className="p-2 text-xs text-muted-foreground">正在读取变更…</div>;
  if (!files.length) return <button type="button" className={actionStyle} onClick={() => setRetry(retry + 1)}>重新读取</button>;
  return <div className="corner-squircle min-w-0 overflow-clip rounded-4xl border"><DiffLines file={files[0]} /></div>;
}

export function TurnFiles({ browser, runId, changes, target }: {
  browser: FilePanelProps; runId: string; changes: RunChanges; target?: ReviewSelection["target"];
}) {
  const read = useContext(ChangesContext)?.read;
  // All files in a turn share the same read.
  const load = useMemo(() => {
    let details: Promise<FileChangeDiff[]> | undefined;
    return async (index: number) => {
      if (!read) throw new Error("会话已不可用。");
      details ??= read(runId).catch((error) => { details = undefined; throw error; });
      const file = (await details)[index];
      if (file?.path !== changes.files[index].path) throw new Error("本轮记录已变化，请重新打开会话。");
      return file;
    };
  }, [read, runId, changes.files]);
  return <ReviewList browser={browser} files={changes.files} load={load} target={target}
    undone={changes.state === "undone"} discontinuous={changes.discontinuous} />;
}
