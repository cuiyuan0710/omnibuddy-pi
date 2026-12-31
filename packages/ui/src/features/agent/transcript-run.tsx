import { memo, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { AgentToolSettings, ContextCompactionResult, ConversationForkPoint, ConversationHistoryItem, ConversationRun, ConversationTool } from "@omnibuddy/contracts";
import { isValid, startOfTomorrow } from "date-fns";
import { Check, ChevronRight, Copy, FoldVertical, GitBranch, Pencil, Plug, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { Message, MessageAction, MessageActions, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningTrigger, useReasoning } from "@/components/ai-elements/reasoning";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { markdownPlugins, MarkdownPluginsContext } from "@/plugins";
import { responseComponents } from "./response-blocks";
import { fileLinkTags, fileNavigation, FileNavigationContext } from "./response-file-links";
import type { FilePanelStore } from "./files/file-panel-state";
import { AttachmentPreview, type AttachmentAccess } from "./attachment-preview";
import { formatFilePath } from "./files/file-reference";
import { FoldScrollContext, useInitialContent } from "./history-content";
import { promptFileReferences } from "./prompt-paths";
import { PromptTagLabel } from "./prompt-tag-label";
import { formatContextTokens, formatResponseTime, isConversationRun, transcriptRows, transcriptTurns, type TranscriptTurn } from "./transcript";
import { ChangeSummary, ToolDiff, ToolRunId } from "./turn-changes";
import { ChangeStats } from "./files/diff-view";

const headingStyle = "py-0.5 text-sm text-muted-foreground";
const triggerStyle = `group/fold flex min-w-0 max-w-full items-center gap-1.5 text-left hover:text-foreground ${headingStyle}`;
const chevron = <ChevronRight aria-hidden className="size-3.5 shrink-0 group-aria-expanded/fold:rotate-90 motion-safe:transition-[rotate] motion-safe:duration-150" />;

function useFoldTrigger(open: boolean) {
  const onFoldOpen = useContext(FoldScrollContext);
  const opening = useRef<HTMLButtonElement | null>(null);

  // Only user-triggered opens should interrupt following the latest message.
  // The panel mounts next to its trigger before the first resize notification.
  useLayoutEffect(() => {
    const panel = opening.current?.nextElementSibling;
    opening.current = null;
    if (open && panel) onFoldOpen(panel);
  }, [open, onFoldOpen]);

  return (event: MouseEvent<HTMLButtonElement>) => {
    opening.current = open ? null : event.currentTarget;
  };
}

function FoldPanel({ className, children }: { className: string; children: ReactNode }) {
  return (
    <CollapsibleContent className="transcript-fold">
      <div className={`ml-[7px] mt-2 min-w-0 border-l pl-3 ${className}`}>{children}</div>
    </CollapsibleContent>
  );
}

function Fold({ label, children, active = false, triggerClassName = "" }: {
  label: ReactNode; children: ReactNode; active?: boolean; triggerClassName?: string;
}) {
  const [open, setOpen] = useState<boolean>();
  const onClickCapture = useFoldTrigger(open ?? active);
  return (
    <Collapsible open={open ?? active} onOpenChange={setOpen} className="min-w-0">
      <CollapsibleTrigger className={`${triggerStyle} ${triggerClassName}`} onClickCapture={onClickCapture}>{label}{chevron}</CollapsibleTrigger>
      <FoldPanel className="flex flex-col gap-2">{children}</FoldPanel>
    </Collapsible>
  );
}

const toolNames: Record<string, string> = {
  read: "读取文件", edit: "编辑文件", write: "写入文件", bash: "执行命令",
  grep: "搜索内容", find: "查找文件", ls: "查看目录", codemode: "执行脚本", tool_search: "查找工具",
};
function displayName(tool: ConversationTool) {
  if (tool.server !== undefined) return ["MCP", tool.server, tool.name].filter(Boolean).join(" · ");
  if (tool.skill) return `读取技能 ${tool.skill}`;
  return Object.hasOwn(toolNames, tool.name) ? toolNames[tool.name] : tool.name;
}

const toolStatusLabels: Record<ConversationTool["status"], string> = {
  queued: "等待执行", running: "执行中", completed: "已完成",
  failed: "失败", cancelled: "已取消", interrupted: "已中断",
};

function ToolDetails({ tool }: { tool: ConversationTool }) {
  return [["参数", tool.input], ["输出", tool.output]].map(([title, text]) => text && (
    <div key={title} className="min-w-0 text-xs text-muted-foreground">
      {title}
      <pre className="corner-squircle mt-1 max-h-64 overflow-auto rounded-xl bg-muted/60 p-3 font-mono leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{text}</pre>
    </div>
  ));
}

function ToolRow({ tool }: { tool: ConversationTool }) {
  const mcp = tool.server !== undefined;
  const builtin = !mcp && !tool.skill && Object.hasOwn(toolNames, tool.name);
  const label = (
    <>
      {tool.status === "failed" && <X aria-hidden className="size-3.5 shrink-0 text-destructive" />}
      {mcp && <Plug className="size-3.5 shrink-0" />}
      <span className={`text-foreground ${builtin ? "shrink-0 whitespace-nowrap" : "truncate"}`}>{displayName(tool)}</span>
      {!tool.skill && (tool.change || tool.target) && <span className="min-w-0 truncate font-mono text-xs">{tool.change?.path ?? tool.target}</span>}
      {tool.change && <ChangeStats files={[tool.change]} />}
      <span className={tool.status === "completed" ? "sr-only" : "shrink-0 text-xs"}>
        {toolStatusLabels[tool.status]}
      </span>
    </>
  );
  return (
    <div className="min-w-0">
      {tool.input || tool.output || tool.change ? (
        <Fold label={label} triggerClassName={tool.change ? "corner-squircle w-full rounded-lg hover:bg-muted" : undefined}>
          {tool.change ? (
            <>
              <ToolDiff id={tool.id} />
              {(tool.input || tool.output) && <Fold label="调用详情"><ToolDetails tool={tool} /></Fold>}
            </>
          ) : <ToolDetails tool={tool} />}
        </Fold>
      ) : <div className={`flex items-center gap-1.5 ${headingStyle}`}>{label}</div>}
      {tool.children && <div className="ml-5 mt-1 space-y-1">{tool.children.map((child) => <ToolRow key={child.id} tool={child} />)}</div>}
    </div>
  );
}

function isActive(tool: ConversationTool) {
  return tool.status === "queued" || tool.status === "running";
}

function ToolGroup({ tools }: { tools: ConversationTool[] }) {
  const active = tools.some(isActive);
  const failures = tools.filter((tool) => tool.status === "failed").length;
  const groups: { name: string; count: number }[] = [];
  for (const tool of tools) {
    const name = displayName(tool);
    const previous = groups.at(-1);
    if (previous?.name === name) previous.count++;
    else groups.push({ name, count: 1 });
  }
  const summary = groups.map(({ name, count }) => count === 1 ? name : `${name} × ${count}`).join("，");
  return (
    <Fold active={active} label={<>
      <span className="truncate">{summary}</span>
      {active && <span className="shrink-0 text-xs">执行中</span>}
      {failures > 0 && (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs">
          <span aria-hidden>·</span>{failures} 项失败
        </span>
      )}
    </>}>
      {tools.map((tool, index) => <ToolRow key={`${index}:${tool.id}`} tool={tool} />)}
    </Fold>
  );
}

const ReasoningHeader = memo(function ReasoningHeader({ text }: { text: string }) {
  const { isOpen, isStreaming } = useReasoning();
  const onClickCapture = useFoldTrigger(isOpen);
  return (
    <ReasoningTrigger className={`${triggerStyle} transition-none`} onClickCapture={onClickCapture}>
      <span className="truncate">{isStreaming ? "正在思考" : "思考过程"}</span>
      {chevron}
      {isStreaming && !isOpen && (
        // Anchor the scroll origin at the latest text without reversing the text itself.
        <span
          aria-hidden
          className="flex min-w-0 flex-1 flex-row-reverse overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-nowrap text-muted-foreground [scrollbar-width:none]"
        >
          <span className="mr-auto shrink-0">{text.trim().replace(/\s+/g, " ")}</span>
        </span>
      )}
    </ReasoningTrigger>
  );
});

function CompactionNotice({ result, automatic }: { result?: ContextCompactionResult; automatic?: boolean }) {
  return (
    <div role="status" className={automatic ? headingStyle : "flex items-center gap-3 py-1 text-xs text-muted-foreground"}>
      {!automatic && <span className="h-px flex-1 bg-border" />}
      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${automatic ? "justify-start" : "justify-center"}`}>
        <span className="inline-flex items-center gap-1.5">
          {!automatic && <FoldVertical aria-hidden className="size-3.5" />}
          {result ? "上下文已压缩" : automatic ? "正在自动压缩上下文…" : "正在压缩上下文…"}
        </span>
        {result?.estimatedTokensAfter != null && (
          <span className="whitespace-nowrap tabular-nums">
            {formatContextTokens(result.tokensBefore)} → 约 {formatContextTokens(result.estimatedTokensAfter)} tokens
          </span>
        )}
      </div>
      {!automatic && <span className="h-px flex-1 bg-border" />}
    </div>
  );
}

function PendingResponse({ text }: { text: string }) {
  useInitialContent(true);
  return <div className="leading-7 whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</div>;
}

function Rows({ rows }: { rows: ReturnType<typeof transcriptRows>["process"] }) {
  const plugins = useContext(MarkdownPluginsContext);
  const navigation = useContext(FileNavigationContext);
  return rows.map((row) => {
    if (row.type === "tools") return <ToolGroup key={row.key} tools={row.tools} />;
    if (row.type === "compaction") return <CompactionNotice key={row.key} result={row.result} automatic />;
    if (row.type === "reasoning") {
      return (
        <Reasoning key={row.key} className="mb-0 min-w-0" defaultOpen={false} isStreaming={row.streaming}>
          <ReasoningHeader text={row.text} />
          <FoldPanel className="text-sm leading-7 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            {row.text}
          </FoldPanel>
        </Reasoning>
      );
    }
    return (
      <div key={row.key} className="assistant-response min-w-0">
        <Suspense fallback={<PendingResponse text={row.text} />}>
          <MessageResponse
            components={responseComponents}
            lineNumbers={false}
            allowedTags={navigation && fileLinkTags}
            remarkPlugins={navigation?.remarkPlugins}
            plugins={plugins}
            className="h-auto min-w-0 leading-7 [overflow-wrap:anywhere]"
            mode={row.streaming ? "streaming" : "static"}
            isAnimating={row.streaming}
          >
            {row.text}
          </MessageResponse>
        </Suspense>
      </div>
    );
  });
}

type ForkReply = (point: ConversationForkPoint) => void;

const messageActionStyle = "rounded-lg text-muted-foreground transition-none [&>svg]:size-3.5!";

function CopyMessageAction({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
      toast.error(`${label}失败`);
    }
  }

  const Icon = copied ? Check : Copy;
  return (
    <MessageAction className={messageActionStyle} tooltip={copied ? "已复制" : label} onClick={copy}>
      <Icon aria-hidden />
    </MessageAction>
  );
}

function ResponseActions({ text, date, today, onFork }: { text: string; date: Date; today: Date; onFork?: () => void }) {
  // Align the reply icons with the text while keeping 28px hit targets.
  return (
    <MessageActions className="gap-4 [&>button]:-mx-[7px]">
      <CopyMessageAction text={text} label="复制回复" />
      <MessageAction
        className={messageActionStyle}
        tooltip="从这里新建对话"
        disabled={!onFork}
        onClick={onFork}
      >
        <GitBranch aria-hidden />
      </MessageAction>
      {isValid(date) && (
        <time dateTime={date.toISOString()} className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {formatResponseTime(date, today)}
        </time>
      )}
    </MessageActions>
  );
}

const terminalLabels = {
  completed: "已完成",
  cancelled: "已取消",
  interrupted: "任务已中断",
  failed: "任务未完成",
};

function workLabel(run: ConversationRun, status?: string) {
  if (run.finishedAt == null || run.startedAt == null) return status ?? "工作过程";
  const seconds = Math.max(1, Math.round((run.finishedAt - run.startedAt) / 1000));
  const duration = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  const prefix = status && run.status !== "completed" ? `${status} · ` : "";
  return `${prefix}用时 ${duration}`;
}

const UserPrompt = memo(function UserPrompt({ text, cwd }: { text: string; cwd?: string }) {
  const navigation = useContext(FileNavigationContext);
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end, path, label, kind } of promptFileReferences(text)) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<PromptTagLabel key={start} label={label} kind={kind} tooltip={formatFilePath(path, cwd ?? navigation?.cwd)} />);
    cursor = end;
  }
  if (!parts.length) return text;
  return <div className="min-w-0">{parts}{text.slice(cursor)}</div>;
});

type MessageEdit = { runId: string; open: () => void; editor?: ReactNode };

const TranscriptRun = memo(function TranscriptRun({ run, turnIndex, today, attachments, conversation, onFork, edit }: AttachmentAccess & {
  run: TranscriptTurn; turnIndex: number; today: Date; onFork?: ForkReply;
  edit?: MessageEdit;
}) {
  const hasPrompt = Boolean(run.prompt || run.attachments?.length);
  const { beforePrompt, process, final, answerText } = transcriptRows(run);
  const progress = <>
    {run.skill && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Sparkles className="size-4" />使用技能 {run.skill}</div>}
    <ToolRunId value={run.id}><Rows rows={process} /></ToolRunId>
  </>;
  const hasProgress = process.length > 0 || !!run.skill;
  const waiting = run.status === "running" && !hasProgress && !beforePrompt.some((row) => row.type === "compaction" && !row.result);
  return (
    <>
      <Rows rows={beforePrompt} />
      {hasPrompt && (edit?.editor ?? <Message from="user" data-turn-start="" className="group/prompt w-fit [.is-assistant+&]:mt-4">
        <MessageContent className="chat-text corner-squircle whitespace-pre-wrap [overflow-wrap:anywhere]">
          {run.mode && <span className="text-xs text-muted-foreground">{run.mode === "steer" ? "引导" : "追问"}</span>}
          {run.attachments?.length ? (
            <div className="flex flex-wrap gap-1.5">
              {run.attachments.map((file) => (
                <div key={file.id} className="corner-squircle flex h-8 min-w-0 max-w-44 items-center gap-1 rounded-lg border bg-foreground/5 p-[3px] text-sm">
                  <AttachmentPreview file={file} attachments={attachments} conversation={conversation} />
                </div>
              ))}
            </div>
          ) : null}
          {run.prompt && <UserPrompt text={run.prompt} cwd={conversation?.cwd} />}
        </MessageContent>
        {(edit || run.prompt) && <MessageActions className={cn(
          "ml-auto gap-0.5",
          "pointer-events-none opacity-0 group-hover/prompt:pointer-events-auto group-hover/prompt:opacity-100",
          "has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
        )}>
          {edit && <MessageAction tooltip="编辑消息" onClick={edit.open} className={messageActionStyle}>
            <Pencil aria-hidden />
          </MessageAction>}
          {run.prompt && <CopyMessageAction text={run.prompt} label="复制消息" />}
        </MessageActions>}
      </Message>)}
      {(!run.continued || hasProgress || final.length > 0) && <Message from="assistant" data-turn-start={hasPrompt ? undefined : ""} className="max-w-full">
        <MessageContent className="w-full gap-3 overflow-visible">
          {waiting && <span className={headingStyle}>正在处理中…</span>}
          {run.status === "running" ? progress : (
            <Fold
              label={<span className="truncate">{workLabel(run, final.length ? undefined : terminalLabels[run.status])}</span>}
              active={hasProgress && (!final.length || process.some((row) => row.type === "compaction"))}
            >
              {hasProgress ? progress : <span className="text-sm text-muted-foreground">暂无工作记录</span>}
            </Fold>
          )}
          <ToolRunId value={run.id}><Rows rows={final} /></ToolRunId>
          {run.changes && <ChangeSummary runId={run.id} changes={run.changes} />}
        </MessageContent>
        {answerText && (
          <ResponseActions
            text={answerText}
            date={new Date(run.finishedAt ?? run.startedAt)}
            today={today}
            onFork={onFork && (() => onFork({ runId: run.id, turnIndex }))}
          />
        )}
      </Message>}
    </>
  );
});

export default function Transcript({ history, plugins, attachments, conversation, files, cwd, compacting, onFork, edit }: AttachmentAccess & {
  history: ConversationHistoryItem[];
  edit?: MessageEdit;
  onFork?: ForkReply;
  plugins?: AgentToolSettings["plugins"];
  files: FilePanelStore;
  cwd?: string;
  compacting: boolean;
}) {
  const [today, setToday] = useState(() => new Date());
  const markdown = useMemo(() => markdownPlugins(plugins), [plugins]);
  const navigation = useMemo(() => cwd ? fileNavigation(files, cwd) : undefined, [files, cwd]);

  useEffect(() => {
    const timer = window.setTimeout(() => setToday(new Date()), startOfTomorrow().getTime() - Date.now());
    return () => window.clearTimeout(timer);
  }, [today]);

  return (
    <FileNavigationContext value={navigation}>
      <MarkdownPluginsContext value={markdown}>
        {history.map((item, index) => isConversationRun(item)
          ? transcriptTurns(item).map((turn, part) => (
            <TranscriptRun key={item.id + "-" + part} run={turn} turnIndex={part} today={today}
              edit={part === 0 && item.id === edit?.runId ? edit : undefined}
              attachments={attachments} conversation={conversation} onFork={onFork} />
          ))
          : <CompactionNotice key={`compaction-${item.result.entryId ?? index}`} result={item.result} />)}
        {compacting && <CompactionNotice />}
      </MarkdownPluginsContext>
    </FileNavigationContext>
  );
}
