import { useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  AgentModelOption,
  AgentModelSelection,
  ContextUsageInfo,
  ConversationSummary,
  UiRuntime,
  WorkspaceProject,
} from "@omnibuddy/contracts";
import { agentThinkingLevelLabel } from "@omnibuddy/contracts";
import { Check, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { Message, MessageContent } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  type PromptInputMessage,
} from "@/components/ai-elements/prompt-input";
import { NewChatProjectBar } from "./new-chat-project-bar";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";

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
  modelSettingsRevision,
  onSelectProject,
  onChooseRemoteHost,
  onConversationRunEnded,
  onConversationCreated,
}: {
  runtime: UiRuntime;
  appName: string;
  projectName?: string;
  projectId?: string;
  selectedConversation?: ConversationSummary;
  selectedHostId?: string;
  selectedCwd?: string;
  modelSettingsRevision: number;
  onSelectProject: (project: WorkspaceProject) => Promise<boolean>;
  onChooseRemoteHost?: () => void;
  onConversationRunEnded: () => void;
  onConversationCreated: (conversation: ConversationSummary) => void;
}) {
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [modelOptions, setModelOptions] = useState<AgentModelOption[]>([]);
  const [modelSelection, setModelSelection] = useState<AgentModelSelection>();
  const [contextUsage, setContextUsage] = useState<ContextUsageInfo | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const activeAssistantLineId = useRef<string | undefined>(undefined);
  const activeSessionId = useRef<string | undefined>(undefined);
  const activeRunId = useRef<string | undefined>(undefined);
  const activeContextKey = useRef("");
  const skipHistoryForSession = useRef<string | undefined>(undefined);
  const modelSelectionRef = useRef<AgentModelSelection | undefined>(undefined);
  const modelSelectionContextRef = useRef("");
  const pendingNewSessionModelRef = useRef<{ contextKey: string; selection: AgentModelSelection } | undefined>(undefined);
  const createdConversationModelRef = useRef<{ sessionId: string; selection: AgentModelSelection } | undefined>(undefined);
  const contextKey = `${selectedHostId ?? "local"}|${selectedCwd ?? ""}|${selectedConversation?.id ?? ""}`;
  const workingDirectory = selectedCwd ?? selectedConversation?.cwd;
  const modelContextKey = `${selectedHostId ?? "local"}|${workingDirectory ?? ""}`;
  const modelSelectionContextKey = `${modelContextKey}|${selectedConversation?.id ?? "new"}`;

  useEffect(() => {
    if (!selectedConversation || !workingDirectory || !runtime.conversations) {
      setContextUsage(null);
      return;
    }
    let active = true;
    const refresh = () => {
      void runtime.conversations!.getContextUsage(selectedConversation.id, workingDirectory, selectedHostId)
        .then((usage) => { if (active) setContextUsage(usage); })
        .catch(() => { if (active) setContextUsage(null); });
    };
    const refreshEventTypes = new Set([
      "message_end",
      "tool_execution_end",
      "turn_end",
      "agent_settled",
      "compaction_end",
      "session_info_changed",
    ]);
    refresh();
    const unsubscribe = runtime.conversations.subscribe((event) => {
      if (event.sessionId !== selectedConversation.id || event.hostId !== selectedHostId) return;
      const payload = event.payload as { type?: unknown } | undefined;
      if (typeof payload?.type === "string" && refreshEventTypes.has(payload.type)) refresh();
    });
    return () => { active = false; unsubscribe(); };
  }, [runtime.conversations, selectedConversation?.id, selectedHostId, workingDirectory]);

  useEffect(() => {
    if (!runtime.conversations || (selectedHostId && !workingDirectory)) {
      setModelOptions([]);
      setModelSelection(undefined);
      modelSelectionRef.current = undefined;
      modelSelectionContextRef.current = "";
      pendingNewSessionModelRef.current = undefined;
      createdConversationModelRef.current = undefined;
      return;
    }
    let active = true;
    void Promise.all([
      runtime.conversations.listModels(workingDirectory, selectedHostId),
      selectedConversation && workingDirectory
        ? runtime.conversations.getModelSettings(selectedConversation.id, workingDirectory, selectedHostId)
        : Promise.resolve(undefined),
    ]).then(([options, current]) => {
      if (!active) return;
      setModelOptions(options);
      const pending = pendingNewSessionModelRef.current;
      const createdConversation = createdConversationModelRef.current;
      const createdConversationIsCurrent = Boolean(createdConversation && selectedConversation
        && createdConversation.sessionId === selectedConversation.id);
      const currentMatchesCreatedSelection = Boolean(createdConversation && createdConversationIsCurrent && current
        && current?.providerId === createdConversation.selection.providerId
        && current.modelId === createdConversation.selection.modelId
        && current.thinkingLevel === createdConversation.selection.thinkingLevel);
      const preservedCreatedSelection = createdConversation && selectedConversation
        && createdConversation.sessionId === selectedConversation.id
        && !currentMatchesCreatedSelection
        ? createdConversation.selection
        : undefined;
      const preserved = preservedCreatedSelection
        ?? current
        ?? (pending?.contextKey === modelContextKey ? pending.selection : undefined)
        ?? (modelSelectionContextRef.current === modelSelectionContextKey ? modelSelectionRef.current : undefined);
      const preservedOption = preserved
        ? options.find((option) => option.providerId === preserved.providerId && option.modelId === preserved.modelId)
        : undefined;
      const initial = preserved && preservedOption
        ? {
            ...preserved,
            thinkingLevel: preservedOption.supportedThinkingLevels.includes(preserved.thinkingLevel)
              ? preserved.thinkingLevel
              : preservedOption.supportedThinkingLevels[0] ?? "off",
          }
        : (options[0] ? {
            providerId: options[0].providerId,
            modelId: options[0].modelId,
            thinkingLevel: options[0].supportedThinkingLevels[0] ?? "off",
          } : undefined);
      if (initial) {
        modelSelectionRef.current = initial;
        modelSelectionContextRef.current = modelSelectionContextKey;
      }
      if (pending?.contextKey === modelContextKey) pendingNewSessionModelRef.current = undefined;
      if (createdConversation && currentMatchesCreatedSelection) createdConversationModelRef.current = undefined;
      setModelSelection(initial);
    }).catch(() => {
      if (active) toast.error("模型列表加载失败", { description: "请检查模型设置或远程主机连接。" });
    });
    return () => { active = false; };
  }, [runtime.conversations, workingDirectory, selectedConversation?.id, selectedHostId, modelContextKey, modelSelectionContextKey, modelSettingsRevision]);

  useEffect(() => {
    if (activeContextKey.current === contextKey) return;
    if (selectedConversation?.id && activeSessionId.current === selectedConversation.id) {
      activeContextKey.current = contextKey;
      return;
    }
    setLines([]);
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
    }).catch((reason: unknown) => {
      if (active) toast.error("无法加载对话历史", { description: reason instanceof Error ? reason.message : undefined });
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
        if (payload.type === "omnibuddy_run_end") onConversationRunEnded();
        if (payload.type === "omnibuddy_run_end" && payload.status === "failed") toast.error("Pi 本轮运行失败", { description: "请检查模型登录配置和远端日志。" });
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
  }, [runtime.conversations, selectedConversation?.id, selectedHostId, onConversationRunEnded]);

  async function submit(message: PromptInputMessage): Promise<void> {
    const prompt = message.text.trim();
    if (!prompt || !runtime.conversations || historyLoading || status === "submitted" || status === "streaming") return;
    activeAssistantLineId.current = undefined;
    activeRunId.current = undefined;
    setLines((current) => [...current, { id: `user-${Date.now()}`, role: "user", text: prompt }]);
    setStatus("submitted");
    try {
      let conversation = selectedConversation;
      if (!conversation) {
        conversation = await runtime.conversations.create(projectId, selectedHostId, selectedHostId ? selectedCwd : undefined);
        if (modelSelection) {
          createdConversationModelRef.current = { sessionId: conversation.id, selection: modelSelection };
        }
        activeSessionId.current = conversation.id;
        activeContextKey.current = `${selectedHostId ?? "local"}|${selectedCwd ?? ""}|${conversation.id}`;
        skipHistoryForSession.current = conversation.id;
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
        ...(!selectedConversation && modelSelection ? { model: modelSelection } : {}),
      });
      activeRunId.current = runId;
    } catch (reason) {
      toast.error("发送消息失败", { description: reason instanceof Error ? reason.message : undefined });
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
      toast.error("停止任务失败", { description: reason instanceof Error ? reason.message : undefined });
    }
  }

  async function updateModelSelection(next: AgentModelSelection): Promise<void> {
    const previous = modelSelection;
    modelSelectionRef.current = next;
    modelSelectionContextRef.current = modelSelectionContextKey;
    const selectedSessionId = selectedConversation?.id;
    if (selectedSessionId && createdConversationModelRef.current?.sessionId === selectedSessionId) {
      createdConversationModelRef.current = { sessionId: selectedSessionId, selection: next };
    }
    if (!selectedConversation) {
      pendingNewSessionModelRef.current = { contextKey: modelContextKey, selection: next };
    }
    setModelSelection(next);
    if (!selectedConversation || !workingDirectory || !runtime.conversations) return;
    try {
      await runtime.conversations.setModelSettings(selectedConversation.id, workingDirectory, next, selectedHostId);
    } catch {
      if (previous) {
        modelSelectionRef.current = previous;
        modelSelectionContextRef.current = modelSelectionContextKey;
        if (!selectedConversation) pendingNewSessionModelRef.current = { contextKey: modelContextKey, selection: previous };
        setModelSelection(previous);
      }
      toast.error("模型设置未保存", { description: "请检查模型的登录状态后重试。" });
    }
  }

  const conversationStarted = Boolean(selectedConversation || lines.length > 0);
  const modelGroups = modelOptions.reduce<Array<{ providerId: string; providerName: string; models: AgentModelOption[] }>>((groups, model) => {
    let group = groups.find((item) => item.providerId === model.providerId);
    if (!group) {
      group = { providerId: model.providerId, providerName: model.providerName, models: [] };
      groups.push(group);
    }
    group.models.push(model);
    return groups;
  }, []);
  const currentModel = modelOptions.find((option) => option.providerId === modelSelection?.providerId && option.modelId === modelSelection?.modelId);
  const thinkingLevels = currentModel?.supportedThinkingLevels ?? ["off"];
  const currentModelLabel = currentModel?.name || currentModel?.modelId || "选择模型";
  const composer = (
    <div className="w-full shrink-0 pb-2">
      <div className="relative mx-auto w-full max-w-[57.6rem]">
        {!conversationStarted ? (
          <NewChatProjectBar
            projectName={projectName}
            remote={Boolean(selectedHostId)}
            runtime={runtime}
            onSelectProject={onSelectProject}
            onChooseRemoteHost={runtime.remoteHosts ? onChooseRemoteHost : undefined}
          />
        ) : null}
        <PromptInput className="relative w-full" maxFiles={0} onSubmit={(message: PromptInputMessage) => submit(message)}>
          <PromptInputTextarea placeholder={historyLoading ? "正在加载对话..." : "今天帮你做些什么？"} />
          <PromptInputFooter>
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {conversationStarted && lines.length > 0 && contextUsage?.percent != null
                ? <ContextUsageIndicator usage={contextUsage} />
                : null}
              {modelSelection && modelOptions.length > 0 ? (
                <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                  <PopoverTrigger
                    render={
                      <Button type="button" variant="ghost" size="xs" className="h-8 max-w-56 gap-1.5 self-center px-2 text-sm text-muted-foreground hover:text-foreground" />
                    }
                  >
                    <span className="max-w-40 truncate">{currentModelLabel}</span>
                    {thinkingLevels.length > 1 ? <span className="shrink-0 text-muted-foreground">· {thinkingLevelLabel(modelSelection.thinkingLevel)}</span> : null}
                    <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
                  </PopoverTrigger>
                  <PopoverContent side="top" align="end" sideOffset={8} className="w-[min(18rem,calc(100vw-2rem))] gap-1 p-1">
                    <Command className="h-auto bg-transparent p-0" shouldFilter>
                      <CommandInput placeholder="搜索模型或服务商" wrapperClassName="border-0 bg-transparent" />
                      <ScrollArea className="h-48">
                        <CommandList className="max-h-none overflow-visible">
                          <CommandEmpty>没有匹配的模型。</CommandEmpty>
                          {modelGroups.map((group) => (
                            <CommandGroup key={group.providerId} heading={group.providerName} className="p-0">
                              {group.models.map((model) => {
                                const selected = model.providerId === modelSelection.providerId && model.modelId === modelSelection.modelId;
                                return (
                                  <CommandItem
                                    key={`${model.providerId}/${model.modelId}`}
                                    value={`${group.providerName} ${group.providerId} ${model.name} ${model.modelId}`}
                                    onSelect={() => {
                                      if (!selected) void updateModelSelection({
                                        providerId: model.providerId,
                                        modelId: model.modelId,
                                        thinkingLevel: model.supportedThinkingLevels.includes(modelSelection.thinkingLevel)
                                          ? modelSelection.thinkingLevel
                                          : model.supportedThinkingLevels[0] ?? "off",
                                      });
                                    }}
                                    showIndicator={false}
                                    className="gap-2 px-2 py-1.5"
                                  >
                                    <span className="min-w-0 flex-1 truncate">{model.name || model.modelId}</span>
                                    {selected ? <Check aria-hidden="true" className="size-4 shrink-0" /> : null}
                                  </CommandItem>
                                );
                              })}
                            </CommandGroup>
                          ))}
                        </CommandList>
                      </ScrollArea>
                    </Command>
                    {thinkingLevels.length > 1 ? (
                      <div className="border-t border-border/70 px-2.5 pt-2.5 pb-1">
                        <div className="mb-2 flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">思考强度</span>
                          <span className="font-medium text-foreground">{thinkingLevelLabel(modelSelection.thinkingLevel)}</span>
                        </div>
                        <ThinkingLevelSlider
                          levels={thinkingLevels}
                          value={modelSelection.thinkingLevel}
                          onChange={(level) => void updateModelSelection({ ...modelSelection, thinkingLevel: level })}
                        />
                      </div>
                    ) : null}
                  </PopoverContent>
                </Popover>
              ) : null}
              <div className="flex min-w-0 items-center gap-1">
              <PromptInputSubmit aria-label={status === "streaming" ? "停止任务" : "发送消息"} status={status} onStop={() => void stop()} disabled={status === "submitted"} />
              </div>
            </div>
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  );
  return (
    <section aria-labelledby="agent-workspace-title" className="flex min-h-0 flex-1 flex-col">
      {!conversationStarted ? (
        <div className="mx-auto flex w-full max-w-[57.6rem] flex-1 flex-col items-center justify-center gap-6 pb-8">
          <div className="flex flex-col items-center gap-2 text-center">
            <h2 id="agent-workspace-title" className="text-4xl font-bold tracking-tight text-foreground">{appName}, 我帮你</h2>
            <p className="text-sm text-muted-foreground">把想做的事写下来，剩下的交给我。</p>
          </div>
          {composer}
        </div>
      ) : (
        <>
          <div className="mx-auto flex min-h-0 w-full max-w-[57.6rem] flex-1 flex-col gap-6 overflow-y-auto py-8">
            {lines.map((line) => (
              <Message key={line.id} from={line.role}>
                <MessageContent className="whitespace-pre-wrap">{line.text}</MessageContent>
              </Message>
            ))}
          </div>
          {composer}
        </>
      )}
    </section>
  );
}

function ThinkingLevelSlider({
  levels,
  value,
  onChange,
}: {
  levels: string[];
  value: string;
  onChange: (level: AgentModelSelection["thinkingLevel"]) => void;
}) {
  const selectedIndex = Math.max(0, levels.indexOf(value));
  const position = selectedIndex / (levels.length - 1);
  const sliderStyle = {
    "--thinking-fill-width": selectedIndex === 0 ? "0px" : `calc((100% - 18px) * ${position} + 9px)`,
  } as CSSProperties;

  return (
    <div className="model-thinking-slider" style={sliderStyle}>
      <div aria-hidden="true" className="model-thinking-slider-track" />
      <div aria-hidden="true" className="model-thinking-slider-fill" />
      {levels.map((level, index) => (
        <span
          key={level}
          aria-hidden="true"
          className="model-thinking-slider-tick"
          data-passed={index <= selectedIndex}
          style={{ left: `calc((100% - 18px) * ${index / (levels.length - 1)} + 9px)` }}
        />
      ))}
      <input
        type="range"
        min={0}
        max={levels.length - 1}
        step={1}
        value={selectedIndex}
        aria-label="思考强度"
        aria-valuetext={thinkingLevelLabel(value)}
        className="model-thinking-slider-input"
        onChange={(event) => {
          const level = levels[Number(event.currentTarget.value)];
          if (level) onChange(level as AgentModelSelection["thinkingLevel"]);
        }}
      />
    </div>
  );
}

function ContextUsageIndicator({ usage }: { usage: ContextUsageInfo }) {
  const percent = Math.max(0, Math.min(100, usage.percent ?? 0));
  const color = percent < 60 ? "stroke-muted-foreground" : percent < 85 ? "stroke-amber-500" : "stroke-destructive";
  const radius = 7;
  const circumference = 2 * Math.PI * radius;

  return (
    <div className="group relative flex h-8 self-center items-center">
      <svg width="20" height="20" viewBox="0 0 20 20" className="-rotate-90" role="img" aria-label={`${percent.toFixed(0)}%`}>
        <circle cx="10" cy="10" r={radius} className="fill-none stroke-border" strokeWidth="2.5" />
        <circle
          cx="10"
          cy="10"
          r={radius}
          className={`fill-none ${color}`}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={`${(percent / 100) * circumference} ${circumference}`}
        />
      </svg>
      <div className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground opacity-0 shadow-md group-hover:opacity-100">
        {formatContextTokens(usage.tokens ?? 0)} / {formatContextTokens(usage.contextWindow)} tokens · {percent.toFixed(0)}%
      </div>
    </div>
  );
}

function formatContextTokens(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

function thinkingLevelLabel(level: string): string {
  return agentThinkingLevelLabel(level);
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
