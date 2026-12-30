import type { GitReview, GitReviewRequest } from "@omnibuddy/contracts";
import { GitBranch, Info } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { AnimatedRefreshIcon } from "@/components/ui/animated-refresh-icon";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { promptLabel } from "../transcript";
import { ChangeSummary, TurnFiles, useReviewTurns, type ReviewTurn } from "../turn-changes";
import { ChangeStats } from "./diff-view";
import type { FilePanelProps } from "./file-panel";
import { FileAction, FilePreviewStatus, fileReadError } from "./file-panel-controls";
import { openPanelTab, type ReviewSelection } from "./file-panel-state";
import { ReviewIcon, ReviewSelect, ReviewTotals } from "./review-controls";
import { ReviewList } from "./review-list";
import { cachePatches } from "./review-data";
import { useDirectoryWatch, useGitRevision } from "./file-tree";

type GitSource = GitReviewRequest["source"];
type ReviewProps = FilePanelProps & { selection?: ReviewSelection };

const sources = [
  { value: "turn", label: "上一轮变更" },
  { value: "unstaged", label: "未暂存" },
  { value: "staged", label: "已暂存" },
] as const;
const buttonStyle = "corner-squircle rounded-lg border px-3 py-1.5 text-xs hover:bg-muted";

function GitSummary({ files }: { files: GitReview["files"] }) {
  return (
    <ReviewTotals count={files.length}>
      <ChangeStats files={files} />
      {files.some((file) => file.countsMissing) && (
        <span className="shrink-0 text-muted-foreground" title="仅统计部分文件">
          <Info className="size-3.5 @min-[30rem]:hidden" aria-hidden />
          <span className="@max-[30rem]:sr-only">仅统计部分文件</span>
        </span>
      )}
    </ReviewTotals>
  );
}

function SourceBar({ selection, store, turns, current, refresh, files }: Pick<ReviewProps, "store" | "selection"> & {
  turns: ReviewTurn[]; current?: ReviewTurn; files?: GitReview["files"];
  refresh?: { onClick: () => void; busy: boolean; disabled: boolean };
}) {
  const source = selection?.source ?? "unstaged";
  const history = useMemo(() => turns.slice(1).map((run) => ({
    value: "run:" + run.id, runId: run.id, label: promptLabel(run)?.trim() || "文件编辑", startedAt: run.startedAt,
  })), [turns]);
  const value = current && current.id !== turns[0]?.id ? "run:" + current.id : source;
  function select(next: string) {
    if (next === value && refresh) {
      if (!refresh.disabled) refresh.onClick();
      return;
    }
    const item = sources.find((item) => item.value === next);
    if (item) {
      openPanelTab(store, "review", { source: item.value });
      return;
    }
    const turn = history.find((item) => item.value === next);
    if (turn) openPanelTab(store, "review", { source: "turn", runId: turn.runId });
  }

  return (
    <header className="@container flex h-10 shrink-0 items-center gap-1.5 border-b pr-3 pl-2 text-xs whitespace-nowrap">
      <ReviewSelect label="审查来源" items={sources} history={history} value={value} onSelect={select}
        className="w-40 shrink-0 @max-[21rem]:w-32 @max-[18rem]:w-28 @max-[18rem]:gap-1 @max-[18rem]:px-1 @max-[18rem]:text-xs" />
      {(current || refresh) && (
        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          {current && <ChangeSummary panel runId={current.id} changes={current.changes} />}
          {!!files?.length && <GitSummary files={files} />}
          {refresh && <FileAction icon={<AnimatedRefreshIcon refreshing={refresh.busy} />} label="刷新 Git 变更"
            aria-busy={refresh.busy} disabled={refresh.disabled} onClick={refresh.onClick} />}
        </div>
      )}
    </header>
  );
}

export function ReviewPanel(props: ReviewProps) {
  const turns = useReviewTurns();
  return <ReviewContent {...props} turns={turns} />;
}

const ReviewContent = memo(function ReviewContent({ turns, ...props }: ReviewProps & { turns: ReviewTurn[] }) {
  const { selection, store } = props;
  const source = selection?.source ?? "unstaged";
  if (source !== "turn") return <GitView key={source} {...props} source={source} turns={turns} />;
  const current = selection?.runId ? turns.find((run) => run.id === selection.runId) : turns[0];
  return <>
    <SourceBar store={store} selection={selection} turns={turns} current={current} />
    {current ? (
      <TurnFiles key={current.id} browser={props} runId={current.id} changes={current.changes} target={selection?.target} />
    ) : (
      <Empty role="status" className="corner-squircle">
        <EmptyHeader>
          <EmptyMedia variant="icon" className="corner-squircle"><ReviewIcon aria-hidden /></EmptyMedia>
          <EmptyTitle>{selection?.runId ? "该轮变更记录已不可用" : "暂无可审查的文件变更"}</EmptyTitle>
          {turns.length ? <button type="button" className={buttonStyle}
            onClick={() => openPanelTab(store, "review", { source: "turn" })}>查看最近一轮</button>
            : <EmptyDescription>任务结束后，这里会列出 Pi 使用 edit 和 write 修改的文件。</EmptyDescription>}
        </EmptyHeader>
      </Empty>
    )}
  </>;
});

function GitView({ source, selection, onReconnect, turns, ...browser }: ReviewProps & {
  source: GitSource; turns: ReviewTurn[];
}) {
  const { controls, scope, store } = browser;
  const [online, setOnline] = useState<boolean | undefined>(onReconnect && controls.watchDirectory ? undefined : true);
  useDirectoryWatch(browser, "", undefined, setOnline);
  const revision = useGitRevision(store);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState<GitReview | null | "failed">();
  const refresh = {
    busy: refreshing,
    disabled: !online || refreshing || data === undefined,
    onClick() {
      setRefreshing(true);
      store.setState((state) => ({ gitRevision: state.gitRevision + 1 }));
    },
  };
  const load = useMemo(() => cachePatches(async (index) => {
    if (!data || data === "failed") throw new Error("请刷新审查列表。");
    const file = data.files[index];
    const result = await controls.gitReview(scope, {
      source,
      file: { path: file.path, oldPath: file.oldPath, untracked: file.kind === "untracked" },
    });
    const detail = result?.files[0];
    if (!detail || detail.path !== file.path || detail.kind !== file.kind || detail.oldPath !== file.oldPath ||
      (!file.countsMissing && (file.additions !== detail.additions || file.deletions !== detail.deletions))) {
      throw new Error("文件状态已变化，请刷新审查列表。");
    }
    return detail;
  }), [controls, scope, source, data]);
  useEffect(() => {
    if (!online) {
      setRefreshing(false);
      return;
    }
    let active = true;
    let dismiss: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      void controls.gitReview(scope, { source }).then((result) => {
        if (!active) return;
        setData(result);
        setRefreshing(false);
      }, (error) => {
        if (!active) return;
        setRefreshing(false);
        setData("failed");
        dismiss = fileReadError(store, "无法读取 Git 变更", "请检查工作目录和 Git 状态。", error);
      });
    }, revision ? 180 : 0);
    return () => { active = false; window.clearTimeout(timer); dismiss?.(); };
  }, [controls, scope, store, source, revision, online]);

  const bar = <SourceBar turns={turns} selection={selection} store={store} refresh={refresh}
    files={online && data && data !== "failed" ? data.files : undefined} />;
  if (online === false) return <>{bar}<button type="button" className={buttonStyle + " m-auto"} onClick={onReconnect}>重新连接 SSH</button></>;
  if (data === undefined) return <>{bar}<FilePreviewStatus>正在读取 Git 变更…</FilePreviewStatus></>;
  if (data === null) return <>
    {bar}
    <Empty role="status" className="corner-squircle">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="corner-squircle"><GitBranch aria-hidden /></EmptyMedia>
        <EmptyTitle>当前目录没有可用的 Git 仓库</EmptyTitle>
      </EmptyHeader>
    </Empty>
  </>;
  if (data === "failed") return <>{bar}
    <button type="button" className={buttonStyle + " m-auto"} disabled={refresh.disabled} onClick={refresh.onClick}>重新读取</button>
  </>;

  const { files } = data;
  const empty = source === "staged" ? "没有已暂存的变更" : "没有未暂存的变更";
  return <>
    {bar}
    {!files.length ? <FilePreviewStatus>{empty}</FilePreviewStatus> : <ReviewList browser={browser} files={files} load={load} />}
  </>;
}
