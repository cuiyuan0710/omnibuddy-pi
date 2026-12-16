import { Activity, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type {
  AgentModelOption,
  AgentModelSelection,
  AgentThinkingLevel,
  AgentToolSettings,
  ContextUsageInfo,
  ConversationRun,
  ConversationSummary,
  ThinkingLevelPreference,
  UiRuntime,
  WorkspaceProject,
} from "@omnibuddy/contracts";
import { agentThinkingLevelLabel } from "@omnibuddy/contracts";
import { Check, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import type { SettingsCache } from "@/components/app/settings/use-settings-cache";
import { ConversationMinimap } from "./conversation-minimap";
import { ConversationToolbar } from "./conversation-toolbar";
import { HistoryContent } from "./history-content";
import { Transcript } from "./transcript-run";
import { updateTranscript } from "./transcript";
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
import { useShellStore } from "@/stores/shell-store";

const RECENT_VIEW_LIMIT = 3;
type ConversationView = { key: string; targetKey: string; sessionId?: string; runs: ConversationRun[] };

function conversationKey(hostId?: string, cwd?: string, sessionId?: string) {
  return JSON.stringify([hostId, cwd, sessionId]);
}

function draftThinkingLevel(levels: AgentThinkingLevel[], preferred: ThinkingLevelPreference): AgentThinkingLevel {
  if (preferred !== "auto") {
    if (levels.includes(preferred)) return preferred;
    if (levels.includes("medium")) return "medium";
  }
  return levels[0] ?? "off";
}

/** Agent composer and ordered transcript shared by local and remote sessions. */
export function AgentWorkspacePanel({
  runtime,
  toolCache,
  appName,
  projectName,
  projectId,
  selectedConversation,
  selectedHostId,
  selectedCwd,
  modelSettingsRevision,
  onSelectProject,
  onChooseRemoteHost,
  onConversationCreated,
  onStartTurn,
}: {
  runtime: UiRuntime;
  toolCache: SettingsCache<AgentToolSettings>;
  appName: string;
  projectName?: string;
  projectId?: string;
  selectedConversation?: ConversationSummary;
  selectedHostId?: string;
  selectedCwd?: string;
  modelSettingsRevision: number;
  onSelectProject: (project: WorkspaceProject) => Promise<boolean>;
  onChooseRemoteHost?: () => void;
  onConversationCreated: (conversation: ConversationSummary) => void;
  onStartTurn: (conversation: ConversationSummary, prompt: string, model?: AgentModelSelection) => Promise<void>;
}) {
  const assistantFontSize = useShellStore((state) => state.assistantFontSize);
  const defaultThinkingLevel = useShellStore((state) => state.defaultThinkingLevel);
  const contextKey = conversationKey(selectedHostId, selectedConversation?.cwd ?? selectedCwd, selectedConversation?.id);
  const targetKey = selectedHostId ? `remote:${selectedHostId}` : "local";
  const { load: loadTools } = toolCache;
  useEffect(() => {
    const controls = runtime.resourceSettings?.forTarget(selectedHostId ? { kind: "remote", hostId: selectedHostId } : { kind: "local" });
    if (!controls) return;
    void loadTools(targetKey, () => controls.readToolSettings()).catch(() => toast.error("智能体设置读取失败"));
  }, [loadTools, runtime.resourceSettings, selectedHostId, targetKey]);
  const [views, setViews] = useState<ConversationView[]>(() => [
    { key: contextKey, targetKey, sessionId: selectedConversation?.id, runs: [] },
  ]);
  const { runs } = views[0];
  const activeConversation = useRef<StickToBottomContext>(null);
  const updateRuns = useCallback((update: (runs: ConversationRun[]) => ConversationRun[]) => {
    setViews((previous) => {
      const [current, ...recent] = previous;
      const next = update(current.runs);
      return next === current.runs ? previous : [{ ...current, runs: next }, ...recent];
    });
  }, []);
  const lastRun = runs.at(-1);
  const status = lastRun?.status !== "running" ? "ready" : lastRun.id ? "streaming" : "submitted";
  const [historyLoading, setHistoryLoading] = useState(false);
  const [modelOptions, setModelOptions] = useState<AgentModelOption[]>([]);
  const [baseSelection, setModelSelection] = useState<AgentModelSelection>();
  const [draftLevelOverride, setDraftLevelOverride] = useState<AgentThinkingLevel>();
  const currentModel = modelOptions.find((option) => option.providerId === baseSelection?.providerId && option.modelId === baseSelection?.modelId);
  // 仅在首条消息发送前应用偏好，手动调整的强度优先于默认值。
  const modelSelection = !selectedConversation && baseSelection && currentModel
    ? {
        ...baseSelection,
        thinkingLevel: draftThinkingLevel(currentModel.supportedThinkingLevels, draftLevelOverride ?? defaultThinkingLevel),
      }
    : baseSelection;
  const [contextUsage, setContextUsage] = useState<ContextUsageInfo | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const activeSessionId = useRef<string | undefined>(undefined);
  const pendingCreation = useRef<ConversationRun | undefined>(undefined);
  const skipHistoryForSession = useRef<string | undefined>(undefined);
  const modelSelectionRef = useRef<AgentModelSelection | undefined>(undefined);
  const modelSelectionContextRef = useRef("");
  const pendingNewSessionModelRef = useRef<{ contextKey: string; selection: AgentModelSelection } | undefined>(undefined);
  const createdConversationModelRef = useRef<{ sessionId: string; selection: AgentModelSelection } | undefined>(undefined);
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
    refresh();
    const unsubscribe = runtime.conversations.subscribe((event) => {
      if (event.sessionId !== selectedConversation.id || event.hostId !== selectedHostId) return;
      if (event.type === "context_changed" || (event.type === "run" && event.run.status !== "running")) refresh();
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

  // Restore the existing transcript and its decoded diagrams before the first paint.
  // Only keep settled views; a live run needs a fresh snapshot after switching back.
  useLayoutEffect(() => {
    const sessionId = selectedConversation?.id;
    activeSessionId.current = sessionId;
    setDraftLevelOverride(undefined);
    const created = skipHistoryForSession.current === contextKey;
    setViews((previous) => {
      if (previous[0].key === contextKey) return previous;
      const current = previous.find((view) => view.key === contextKey) ?? {
        key: contextKey, targetKey, sessionId, runs: created ? previous[0].runs : [],
      };
      const recent = previous.filter((view) =>
        view.sessionId && view.key !== contextKey && view.runs.length > 0 && view.runs.at(-1)?.status !== "running",
      );
      return [current, ...recent.slice(0, RECENT_VIEW_LIMIT - 1)];
    });
    return () => { pendingCreation.current = undefined; };
  }, [contextKey, selectedConversation?.id, targetKey]);

  useEffect(() => {
    const conversation = selectedConversation;
    if (!runtime.conversations || !conversation) {
      setHistoryLoading(false);
      return;
    }
    if (skipHistoryForSession.current === contextKey) {
      skipHistoryForSession.current = undefined;
      setHistoryLoading(false);
      return;
    }

    let active = true;
    setHistoryLoading(true);
    void runtime.conversations.history(conversation.id, conversation.cwd, selectedHostId).then((history) => {
      if (!active) return;
      setViews((previous) => {
        const [current, ...recent] = previous;
        if (current.key !== contextKey) return previous;
        return [{ ...current, runs: history }, ...recent];
      });
    }).catch((reason: unknown) => {
      if (active) toast.error("无法加载对话历史", { description: reason instanceof Error ? reason.message : undefined });
    }).finally(() => {
      if (active) setHistoryLoading(false);
    });
    return () => { active = false; };
  }, [runtime.conversations, contextKey, selectedConversation?.id, selectedConversation?.cwd, selectedHostId]);

  useEffect(() => {
    if (!runtime.conversations) return;
    return runtime.conversations.subscribe((event) => {
      if (event.sessionId !== activeSessionId.current || event.hostId !== selectedHostId) return;
      if (event.type === "context_changed") return;
      updateRuns((current) => updateTranscript(current, event));
      if (event.type === "run" && event.run.status === "failed") {
        toast.error("本轮运行失败", { description: "请检查模型配置及运行日志。" });
      }
    });
  }, [runtime.conversations, selectedHostId, updateRuns]);

  async function submit(message: PromptInputMessage): Promise<void> {
    const prompt = message.text.trim();
    if (!prompt || !runtime.conversations || historyLoading || status === "submitted" || status === "streaming") return;
    const pending: ConversationRun = { id: "", prompt, status: "running", steps: [], startedAt: Date.now() };
    updateRuns((current) => [...current, pending]);
    try {
      let conversation = selectedConversation;
      if (!conversation) {
        pendingCreation.current = pending;
        conversation = await runtime.conversations.create(projectId, selectedHostId, selectedHostId ? selectedCwd : undefined);
        // A slow create (e.g. over SSH) must not take focus back from another view.
        if (pendingCreation.current === pending) {
          if (modelSelection) {
            createdConversationModelRef.current = { sessionId: conversation.id, selection: modelSelection };
          }
          activeSessionId.current = conversation.id;
          skipHistoryForSession.current = conversationKey(selectedHostId, conversation.cwd, conversation.id);
          onConversationCreated(conversation);
        }
      }
      await onStartTurn(conversation, prompt, selectedConversation ? undefined : modelSelection);
    } catch (reason) {
      toast.error("发送消息失败", { description: reason instanceof Error ? reason.message : undefined });
      updateRuns((current) => current.map((run) => run === pending ? { ...run, id: `failed-${pending.startedAt}`, status: "failed" } : run));
    }
  }

  async function stop(): Promise<void> {
    if (!runtime.conversations) return;
    const runId = lastRun?.status === "running" ? lastRun.id : undefined;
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

  const conversationStarted = Boolean(selectedConversation || runs.length > 0);
  const title = selectedConversation?.title?.trim();
  const conversationTitle = title && title !== "新对话" ? title : runs[0]?.prompt.trim() || "新对话";
  const modelGroups = modelOptions.reduce<Array<{ providerId: string; providerName: string; models: AgentModelOption[] }>>((groups, model) => {
    let group = groups.find((item) => item.providerId === model.providerId);
    if (!group) {
      group = { providerId: model.providerId, providerName: model.providerName, models: [] };
      groups.push(group);
    }
    group.models.push(model);
    return groups;
  }, []);
  const thinkingLevels = currentModel?.supportedThinkingLevels ?? ["off"];
  const currentModelLabel = currentModel?.name || currentModel?.modelId || "选择模型";
  const composer = (
    <div className="w-full shrink-0 px-4 pb-2">
      <div className="relative mx-auto w-full max-w-4xl">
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
          <PromptInputTextarea
            className="chat-text leading-[30px]"
            placeholder={historyLoading && !runs.length ? "正在加载对话..." : "今天帮你做些什么？"}
          />
          <PromptInputFooter>
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {conversationStarted && runs.length > 0 && contextUsage?.percent != null
                ? <ContextUsageIndicator usage={contextUsage} />
                : null}
              {modelSelection && modelOptions.length > 0 ? (
                <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                  <PopoverTrigger
                    render={
                      <Button type="button" variant="ghost" size="xs" className="h-8 max-w-56 gap-1.5 self-center px-2 text-sm text-foreground" />
                    }
                  >
                    <span className="max-w-40 truncate">{currentModelLabel}</span>
                    {thinkingLevels.length > 1 ? <span className="shrink-0">· {thinkingLevelLabel(modelSelection.thinkingLevel)}</span> : null}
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
                          onChange={(level) => {
                            if (selectedConversation) void updateModelSelection({ ...modelSelection, thinkingLevel: level });
                            else setDraftLevelOverride(level);
                          }}
                        />
                      </div>
                    ) : null}
                  </PopoverContent>
                </Popover>
              ) : null}
              <div className="flex min-w-0 items-center gap-1">
              <PromptInputSubmit aria-label={status === "streaming" ? "停止任务" : "发送消息"} status={status} onStop={() => void stop()} disabled={status === "submitted" || (historyLoading && status === "ready")} />
              </div>
            </div>
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  );
  return (
    <section
      aria-labelledby="agent-workspace-title"
      className="@container relative grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)]"
      style={{ "--chat-font-size": `${assistantFontSize}px` } as CSSProperties}
    >
      {conversationStarted && (
        <ConversationToolbar key={views[0].key} title={conversationTitle} conversation={activeConversation} />
      )}
      <div className="relative col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col pb-4">
        {views.map((view, index) => (
          <Activity key={view.key} mode={index === 0 && conversationStarted ? "visible" : "hidden"}>
            <Conversation
              contextRef={index === 0 ? activeConversation : undefined}
              className="static min-h-0 w-full overflow-visible"
              initial="instant"
              resize="instant"
              aria-label="对话记录"
            >
              <HistoryContent
                hasRuns={view.runs.length > 0}
                live={view.runs.at(-1)?.status === "running"}
                minimap={view.runs.length > 1 && <ConversationMinimap runs={view.runs} />}
              >
                <ConversationContent
                  scrollClassName="px-4"
                  className="mx-auto w-full max-w-4xl gap-6 px-0 pt-5 pb-8"
                >
                  <Transcript runs={view.runs} plugins={toolCache.entries[view.targetKey]?.value?.plugins} />
                </ConversationContent>
                <ConversationScrollButton aria-label="回到最新消息" />
              </HistoryContent>
            </Conversation>
          </Activity>
        ))}
        {!conversationStarted ? (
          <div className="flex w-full flex-1 flex-col items-center justify-center gap-6 pt-4 pb-8">
            <div className="flex flex-col items-center gap-2 px-4 text-center">
              <h2 id="agent-workspace-title" className="text-4xl font-bold tracking-tight text-foreground">{appName}, 我帮你</h2>
              <p className="text-sm text-muted-foreground">把想做的事写下来，剩下的交给我。</p>
            </div>
            {composer}
          </div>
        ) : composer}
      </div>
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
