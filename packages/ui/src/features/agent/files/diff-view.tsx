import { memo, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { ThemedToken } from "shiki";
import type { FileChangeSummary, GitReviewFile } from "@omnibuddy/contracts";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { indexDiff, type DiffRow } from "./diff-rows";
import { FileTypeIcon } from "./file-type-icon";
import { useSourceTokens } from "./source-tokens";

export function ChangeStats({ files, panel }: { files: Pick<FileChangeSummary, "additions" | "deletions">[]; panel?: boolean }) {
  const added = files.reduce((count, file) => count + file.additions, 0);
  const removed = files.reduce((count, file) => count + file.deletions, 0);
  return (
    <span className={cn("inline-flex shrink-0 gap-1.5 font-mono tabular-nums", panel ? "text-sm" : "text-xs")}>
      <span className="text-emerald-700 dark:text-emerald-400">+{added}</span>
      <span className="text-rose-700 dark:text-rose-400">−{removed}</span>
    </span>
  );
}

const labels = { added: "新增", modified: "", untracked: "未跟踪", renamed: "重命名", deleted: "删除", conflict: "冲突" };

export function ChangeFileName({ file, fragment, panel, showDirectory = true }: {
  file: { path: string; oldPath?: string; kind?: GitReviewFile["kind"] };
  fragment?: number;
  panel?: boolean;
  showDirectory?: boolean;
}) {
  const slash = file.path.lastIndexOf("/");
  const name = file.path.slice(slash + 1);
  const directory = file.path.slice(0, slash + 1);
  const title = file.oldPath ? file.oldPath + " → " + file.path : file.path;
  const secondary = cn("text-muted-foreground", panel ? "text-sm" : "text-[11px]");
  return <>
    <FileTypeIcon name={name} />
    <span title={title} className="flex min-w-0 flex-1 items-baseline gap-1.5">
      <span className="min-w-0 truncate font-medium">{name}</span>
      {showDirectory && directory && <span className={cn("min-w-0 flex-1 truncate", secondary)}>{directory}</span>}
    </span>
    {fragment && <span className={cn("shrink-0", secondary)}>片段 {fragment}</span>}
    {file.kind && labels[file.kind] && <span className={cn("shrink-0", secondary)} title={title}>{labels[file.kind]}</span>}
  </>;
}

export const diffLineHeight = 20;

// Changed words can start or end inside a syntax token.
function lineContent({ text, spans, marker }: DiffRow, tokens?: ThemedToken[]) {
  if (!spans && !tokens?.length) return text;
  const parts: ReactNode[] = [];
  let offset = 0, tokenIndex = 0, tokenEnd = 0, spanIndex = 0;
  while (offset < text.length) {
    while (tokens && tokenIndex < tokens.length && tokenEnd <= offset) tokenEnd += tokens[tokenIndex++].content.length;
    const color = tokenEnd > offset ? tokens?.[tokenIndex - 1]?.color : undefined;
    while (spans && spanIndex < spans.length && spans[spanIndex].end <= offset) spanIndex++;
    const span = spans?.[spanIndex];
    const changed = span && offset >= span.start;
    const end = Math.min(text.length, tokenEnd > offset ? tokenEnd : Infinity,
      span ? (changed ? span.end : span.start) : Infinity);
    parts.push(<span key={offset} style={{ color }}
      className={changed ? (marker === "+" ? "bg-emerald-500/30" : "bg-rose-500/30") : undefined}>
      {text.slice(offset, end)}
    </span>);
    offset = end;
  }
  return parts;
}

const CodeRow = memo(function CodeRow({ row, tokens, splitNumbers }: {
  row: DiffRow; tokens?: ThemedToken[]; splitNumbers: boolean;
}) {
  if (row.marker === "@") return <div className="bg-muted/70 text-muted-foreground group-[.is-assistant]:hover:bg-muted">{row.text}</div>;
  if (row.marker === "\\") return <div className="text-muted-foreground group-[.is-assistant]:hover:bg-muted">{row.text}</div>;
  const added = row.marker === "+";
  const removed = row.marker === "-";
  return (
    <div className={cn(
      "flex gap-1.5",
      added && "bg-emerald-500/12 group-[.is-assistant]:hover:bg-emerald-500/20",
      added && "dark:in-[.review-diff]:bg-emerald-500/22 dark:in-[.review-diff]:inset-shadow-[2px_0_var(--color-emerald-500)]",
      removed && "bg-rose-500/12 group-[.is-assistant]:hover:bg-rose-500/20",
      removed && "dark:in-[.review-diff]:bg-rose-500/28 dark:in-[.review-diff]:inset-shadow-[2px_0_var(--color-rose-500)]",
      !added && !removed && "group-[.is-assistant]:hover:bg-muted",
    )}>
      <span aria-hidden className="flex shrink-0 gap-1.5 text-right text-muted-foreground select-none *:w-(--line-width)">
        {splitNumbers && <span>{row.oldLine}</span>}
        <span>{splitNumbers ? row.newLine : row.newLine ?? row.oldLine}</span>
      </span>
      <span aria-hidden className={cn(
        "w-[1ch] shrink-0 select-none",
        added && "text-emerald-600 dark:in-[.review-diff]:text-emerald-300",
        removed && "text-rose-600 dark:in-[.review-diff]:text-rose-300",
      )}>{row.marker}</span>
      <span>{lineContent(row, tokens)}</span>
    </div>
  );
});

export const DiffLines = memo(function DiffLines({ file, first, last }: {
  file: GitReviewFile; first?: number; last?: number;
}) {
  const [limit, setLimit] = useState(240);
  const model = useMemo(() => indexDiff(file.hunks ?? []), [file.hunks]);
  const before = useSourceTokens(file.path, model.before);
  const after = useSourceTokens(file.path, model.after);
  const start = Math.min(first ?? 0, model.count);
  const end = Math.max(start, Math.min(last ?? limit, model.count));
  const rows = useMemo(() => model.slice(start, end), [model, start, end]);

  if (!model.count) return <div className="px-3 py-2 text-xs text-muted-foreground group-[.is-assistant]:pl-4">
    {file.kind === "added" || file.kind === "untracked" ? "新增空文件" : file.kind === "deleted" ? "删除空文件" : "没有文本行变更"}
  </div>;
  return (
    <ScrollArea
      horizontal
      className="min-w-0 font-mono text-xs tabular-nums select-text"
      viewportClassName={cn("h-auto overscroll-x-contain transition-none", last === undefined && "max-h-80")}
      contentProps={{ style: { minWidth: "max-content" } }}
    >
      <div className="w-max min-w-full whitespace-pre [tab-size:2] *:px-3 group-[.is-assistant]:*:pl-4" style={{
        "--line-width": model.numberWidth,
        lineHeight: diffLineHeight + "px",
        paddingTop: start * diffLineHeight,
        paddingBottom: last === undefined ? 0 : (model.count - end) * diffLineHeight,
      } as CSSProperties}>
        {rows.map((row) => <CodeRow key={row.row} row={row} splitNumbers={model.splitNumbers}
          tokens={(row.marker === "-" ? before : after)?.[row.row]} />)}
      </div>
      {last === undefined && model.count > limit && <button type="button"
        className="corner-squircle sticky left-0 m-1 rounded-lg px-2 py-1.5 text-muted-foreground hover:bg-muted"
        onClick={() => setLimit(limit + 240)}>继续显示（剩余 {model.count - limit} 行）</button>}
    </ScrollArea>
  );
});
