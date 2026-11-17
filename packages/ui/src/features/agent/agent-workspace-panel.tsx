import { useEffect, useRef, useState } from "react";
import type { ConversationSummary, UiRuntime } from "@omnibuddy/contracts";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input";
import { NewChatProjectBar } from "./new-chat-project-bar";

interface ChatLine {
  id: string;
  role: "user" | "assistant";
  text: string;
}

/** Agent composer and a small event-backed transcript for local or remote Pi sessions. */
export function AgentWorkspacePanel({
  runtime,
  appName,
  projectName,
  projectId,
  selectedConversation,
  selectedHostId,
  selectedCwd,
  onChooseProject,
  onChooseRemoteHost,
  onConversationCreated,
  onSelectRemoteConversation,
}: {
  runtime: UiRuntime;
  appName: string;
  projectName?: string;
  projectId?: string;
  selectedConversation?: ConversationSummary;
  selectedHostId?: string;
  selectedCwd?: string;
  onChooseProject: () => void;
  onChooseRemoteHost?: () => void;
  onConversationCreated: (conversation: ConversationSummary) => void;
  onSelectRemoteConversation: (conversation?: ConversationSummary) => void;
}) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [error, setError] = useState("");
  const [remoteConversations, setRemoteConversations] = useState<ConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const activeAssistantLineId = useRef<string | undefined>(undefined);
  const activeSessionId = useRef<string | undefined>(undefined);
  const activeRunId = useRef<string | undefined>(undefined);
  const activeContextKey = useRef("");
  const skipHistoryForSession = useRef<string | undefined>(undefined);
  const contextKey = `${selectedHostId ?? "local"}|${selectedCwd ?? ""}|${selectedConversation?.id ?? ""}`;

  useEffect(() => {
    if (activeContextKey.current === contextKey) return;
    if (selectedConversation?.id && activeSessionId.current === selectedConversation.id) {
      activeContextKey.current = contextKey;
      return;
    }
    setLines([]);
    setError("");
    setStatus("ready");
    activeAssistantLineId.current = undefined;
    activeRunId.current = undefined;
    activeSessionId.current = selectedConversation?.id;
    activeContextKey.current = contextKey;
  }, [contextKey, selectedConversation?.id]);

  useEffect(() => {
    const conversation = selectedConversation;
    if (!runtime.conversations || !conversation) {
      setHistoryLoading(false);
      return;
    }
    if (skipHistoryForSession.current === conversation.id) {
      skipHistoryForSession.current = undefined;
      setHistoryLoading(false);
      return;
    }

    let active = true;
    setHistoryLoading(true);
    void runtime.conversations.history(conversation.id, conversation.cwd, selectedHostId).then((messages) => {
      if (!active) return;
      setLines(messages.map((message) => ({ ...message })));
      setError("");
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "无法加载对话历史");
    }).finally(() => {
      if (active) setHistoryLoading(false);
    });
    return () => { active = false; };
  }, [runtime.conversations, selectedConversation?.id, selectedConversation?.cwd, selectedHostId]);

  useEffect(() => {
    if (!runtime.conversations) return;
    return runtime.conversations.subscribe((event) => {
      if (event.sessionId !== activeSessionId.current || event.hostId !== selectedHostId) return;
      const payload = event.payload as { type?: unknown; status?: unknown } | undefined;
      if (payload?.type === "agent_end" || payload?.type === "agent_settled" || payload?.type === "omnibuddy_run_end") {
        setStatus("ready");
        activeRunId.current = undefined;
        if (payload.type === "omnibuddy_run_end" && payload.status === "failed") setError("Pi 本轮运行失败，请检查模型登录配置和远端日志。");
        return;
      }
      const extracted = extractText(event.payload);
      if (!extracted) return;
      setStatus("streaming");
      setLines((current) => {
        const currentAssistantId = activeAssistantLineId.current;
        if (currentAssistantId) {
          return current.map((line) => line.id === currentAssistantId
            ? { ...line, text: extracted.mode === "append" ? line.text + extracted.text : extracted.text }
            : line);
        }
        const id = `assistant-${Date.now()}`;
        activeAssistantLineId.current = id;
        return [...current, { id, role: "assistant", text: extracted.text }];
      });
    });
  }, [runtime.conversations, selectedConversation?.id, selectedHostId]);

  useEffect(() => {
    if (!runtime.conversations || !selectedHostId || !selectedCwd) {
      setRemoteConversations([]);
      return;
    }
    let active = true;
    void runtime.conversations.list(undefined, selectedHostId, selectedCwd).then((conversations) => {
      if (!active) return;
      setRemoteConversations(conversations);
      if (!selectedConversation) onSelectRemoteConversation(conversations[0]);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "无法加载远程对话");
    });
    return () => { active = false; };
  }, [runtime.conversations, selectedHostId, selectedCwd]);

  async function submit(message: PromptInputMessage): Promise<void> {
    const prompt = message.text.trim();
    if (!prompt || !runtime.conversations || historyLoading || status === "submitted" || status === "streaming") return;
    setError("");
    activeAssistantLineId.current = undefined;
    activeRunId.current = undefined;
    setLines((current) => [...current, { id: `user-${Date.now()}`, role: "user", text: prompt }]);
    setStatus("submitted");
    try {
      let conversation = selectedConversation;
      if (!conversation) {
        conversation = await runtime.conversations.create(projectId, selectedHostId, selectedHostId ? selectedCwd : undefined);
        activeSessionId.current = conversation.id;
        activeContextKey.current = `${selectedHostId ?? "local"}|${selectedCwd ?? ""}|${conversation.id}`;
        skipHistoryForSession.current = conversation.id;
        if (selectedHostId) setRemoteConversations((current) => [conversation!, ...current.filter((item) => item.id !== conversation!.id)]);
        onConversationCreated(conversation);
      }
      const cwd = selectedHostId ? selectedCwd ?? conversation.cwd : conversation.cwd;
      if (!cwd) throw new Error("请先选择一个工作目录。");
      setStatus("streaming");
      const { runId } = await runtime.conversations.startTurn({
        sessionId: conversation.id,
        cwd,
        prompt,
        hostId: selectedHostId,
      });
      activeRunId.current = runId;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "发送消息失败");
      setStatus("error");
    }
  }

  async function stop(): Promise<void> {
    if (!runtime.conversations) return;
    // The active run identifier is returned by startTurn and retained below.
    const runId = activeRunId.current;
    if (!runId) return;
    try {
      await runtime.conversations.abort(runId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "停止任务失败");
    }
  }

  return (
    <section aria-labelledby="agent-workspace-title" className="flex min-h-[calc(100svh-9rem)] flex-col">
      {selectedHostId && selectedCwd ? (
        <div className="mx-auto flex w-full max-w-3xl items-center gap-2 pb-2">
          <label className="shrink-0 text-xs text-muted-foreground" htmlFor="remote-conversation-select">远程对话</label>
          <select
            id="remote-conversation-select"
            aria-label="选择远程对话"
            className="min-w-0 flex-1 rounded-lg border border-input bg-background px-2 py-1.5 text-xs text-foreground"
            value={selectedConversation?.id ?? ""}
            onChange={(event) => onSelectRemoteConversation(remoteConversations.find((item) => item.id === event.target.value))}
          >
            <option value="">新对话</option>
            {remoteConversations.map((conversation) => <option key={conversation.id} value={conversation.id}>{conversation.title}</option>)}
          </select>
          <Button type="button" size="xs" variant="outline" onClick={() => onSelectRemoteConversation(undefined)}>
            <Plus aria-hidden="true" />新对话
          </Button>
        </div>
      ) : null}
      {lines.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-8">
          <h2 id="agent-workspace-title" className="text-4xl font-bold tracking-tight text-foreground">{appName}, 我帮你</h2>
          <p className="text-sm text-muted-foreground">把想做的事写下来，剩下的交给我。</p>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 py-8">
          {lines.map((line) => (
            <Message key={line.id} from={line.role}>
              <MessageContent className="whitespace-pre-wrap">{line.text}</MessageContent>
            </Message>
          ))}
        </div>
      )}
      <div className="shrink-0 pb-2">
        <div className="relative mx-auto w-full max-w-3xl">
          <NewChatProjectBar
            projectName={selectedCwd || projectName}
            remote={Boolean(selectedHostId)}
            onChooseProject={onChooseProject}
            onChooseRemoteHost={runtime.remoteHosts ? onChooseRemoteHost : undefined}
          />
          <PromptInput className="relative w-full" maxFiles={0} onSubmit={(message: PromptInputMessage) => submit(message)}>
            <PromptInputTextarea disabled={historyLoading} placeholder={historyLoading ? "正在加载对话..." : selectedHostId || projectName ? "今天帮你做些什么？" : "先选择项目文件夹或远程目录"} />
            <PromptInputFooter>
              <div className="ml-auto flex min-w-0 items-center gap-1">
              <PromptInputSubmit aria-label={status === "streaming" ? "停止任务" : "发送消息"} status={status} onStop={() => void stop()} disabled={historyLoading || status === "submitted"} />
              </div>
            </PromptInputFooter>
          </PromptInput>
        </div>
        {error ? <p role="alert" className="mt-2 text-center text-xs text-destructive">{error}</p> : null}
        <p className="mt-3.5 w-full text-center text-xs text-muted-foreground">内容由 AI 生成，请核实重要消息</p>
      </div>
    </section>
  );
}

function extractText(payload: unknown): { mode: "append" | "replace"; text: string } | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const event = payload as Record<string, unknown>;
  if (event.type === "agent_end" || event.type === "agent_settled") return undefined;
  const message = event.message && typeof event.message === "object" ? event.message as Record<string, unknown> : undefined;
  if (message?.role && message.role !== "assistant") return undefined;
  const content = message?.content;
  if (Array.isArray(content)) {
    const text = content.filter((part): part is { type: string; text: string } => Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string")).map((part) => part.text).join("");
    if (text) return { mode: "replace", text };
  }
  if (typeof message?.text === "string") return { mode: "replace", text: message.text };
  const update = event.assistantMessageEvent as { type?: unknown; delta?: unknown } | undefined;
  if (event.type === "message_update" && update?.type === "text_delta" && typeof update.delta === "string") {
    return { mode: "append", text: update.delta };
  }
  return undefined;
}
