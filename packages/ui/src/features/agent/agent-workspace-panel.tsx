import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type {
  AgentModelOption,
  AgentModelSelection,
  AgentThinkingLevel,
  AgentToolSettings,
  ContextUsageInfo,
  ConversationEvent,
  ConversationRun,
  ConversationSummary,
  ThinkingLevelPreference,
  UiRuntime,
  WorkspaceProject,
  WorkspaceFileScope,
} from "@omnibuddy/contracts";
import { agentThinkingLevelLabel, newCloudRequestId } from "@omnibuddy/contracts";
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
import { userFacingError } from "@/lib/user-facing-error";
import { createFilePanelStore, refreshAfterRun, type FilePanelStore } from "./files/file-panel-state";
import { fileNavigation, FileNavigationContext } from "./response-file-links";

const RECENT_VIEW_LIMIT = 3;
type ConversationView = { key: string; targetKey: string; sessionId?: string; runs: ConversationRun[]; files: FilePanelStore };
type Draft = { text: string; restored?: { requestId: string; previous: string } };

function conversationKey(hostId?: string, cwd?: string, sessionId?: string, projectId?: string) {
  return JSON.stringify([hostId, cwd, sessionId, projectId]);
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
  cloudOnline,
  snapshotRevision,
  onOpenModelSettings,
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
  cloudOnline: boolean;
  snapshotRevision: number;
  onOpenModelSettings: () => void;
  onSelectProject: (project: WorkspaceProject) => Promise<boolean>;
  onChooseRemoteHost?: () => void;
  onConversationCreated: (conversation: ConversationSummary) => void;
  onStartTurn: (conversation: ConversationSummary, prompt: string, model?: AgentModelSelection, requestId?: string) => Promise<void>;
}) {
  const assistantFontSize = useShellStore((state) => state.assistantFontSize);
  const defaultThinkingLevel = useShellStore((state) => state.defaultThinkingLevel);
  const contextKey = conversationKey(selectedHostId, selectedConversation?.cwd ?? selectedCwd, selectedConversation?.id, projectId);
  const filePlatform = selectedHostId || runtime.cloud ? "linux" : runtime.platform;
  const targetKey = selectedHostId ? `remote:${selectedHostId}` : "local";
  const { load: loadTools } = toolCache;
  useEffect(() => {
    const controls = runtime.resourceSettings?.forTarget(selectedHostId ? { kind: "remote", hostId: selectedHostId } : { kind: "local" });
    if (!controls) return;
    const refresh = (force: boolean) => {
      void loadTools(targetKey, () => controls.readToolSettings(), force).catch(() => toast.error("智能体设置读取失败"));
    };
    refresh(false);
    return runtime.cloud?.subscribe((change) => {
      if (change.type === "resources" || change.type === "snapshot") refresh(true);
    });
  }, [loadTools, runtime.cloud, runtime.resourceSettings, selectedHostId, targetKey]);
  const [views, setViews] = useState<ConversationView[]>(() => [
    { key: contextKey, targetKey, sessionId: selectedConversation?.id, runs: [], files: createFilePanelStore(filePlatform) },
  ]);
  const { runs } = views[0];
  const fileScope = useMemo<WorkspaceFileScope | undefined>(() => {
    if (!runtime.files || !cloudOnline) return undefined;
    if (projectId) return { kind: "project", projectId, hostId: selectedHostId };
    if (!selectedHostId && selectedConversation?.id) return { kind: "daily", sessionId: selectedConversation.id };
    return undefined;
  }, [projectId, runtime.files, cloudOnline, selectedConversation?.id, selectedHostId]);
  const reconnectFiles = useCallback(async () => {
    if (!selectedHostId || !runtime.remoteHosts) return;
    try {
      const host = await runtime.remoteHosts.connect(selectedHostId);
      if (host.status !== "connected" || host.runtimeStatus !== "ready") onChooseRemoteHost?.();
    } catch (error) {
      toast.error("SSH 重连失败", { description: error instanceof Error ? error.message : undefined });
    }
  }, [selectedHostId, runtime.remoteHosts, onChooseRemoteHost]);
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
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const historyEvents = useRef<ConversationEvent[] | undefined>(undefined);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const submitting = useRef(new Map<string, string | undefined>());
  const acknowledge = useCallback((key: string | undefined, accepted: ConversationRun[]) => {
    for (const [source, id] of submitting.current) {
      if (id && accepted.some((run) => run.requestId === id)) submitting.current.delete(source);
    }
    if (!key) return;
    // An event or restored history can arrive after both HTTP attempts timed out.
    // Undo only our automatic draft restoration. Editing the text clears this marker.
    setDrafts((current) => {
      const receipt = current[key]?.restored;
      if (!receipt || !accepted.some((run) => run.requestId === receipt.requestId)) return current;
      return { ...current, [key]: { text: receipt.previous } };
    });
  }, []);
  const [stopping, setStopping] = useState<string>();
  const [savingModel, setSavingModel] = useState<string>();
  const [modelRefresh, setModelRefresh] = useState(0);
  const [modelOptions, setModelOptions] = useState<AgentModelOption[]>([]);
  const [modelStatus, setModelStatus] = useState<"loading" | "ready" | "failed">("loading");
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
  const fileStore = views[0].files;
  const navigation = useMemo(() => fileScope && workingDirectory
    ? fileNavigation(fileStore, workingDirectory)
    : undefined, [fileScope, fileStore, workingDirectory]);
  const modelContextKey = `${selectedHostId ?? "local"}|${workingDirectory ?? ""}`;
  const modelSelectionContextKey = `${modelContextKey}|${selectedConversation?.id ?? "new"}`;
  const cloudBusy = Boolean(runtime.cloud && (status !== "ready" || !cloudOnline || historyLoading || historyFailed));
  const modelLocked = cloudBusy || savingModel === contextKey || Boolean(runtime.cloud && modelStatus !== "ready");
  const sendBlocked = historyLoading || historyFailed || !cloudOnline || savingModel === contextKey
    || Boolean(runtime.cloud && (modelStatus !== "ready" || !currentModel));
  useEffect(() => { if (cloudBusy) setModelPickerOpen(false); }, [cloudBusy]);
  const unavailableModel = runtime.cloud && modelSelection && !currentModel
    ? `${modelSelection.providerId}/${modelSelection.modelId}` : undefined;
  useEffect(() => {
    if (unavailableModel) toast.warning("当前模型已停用或不可用，请重新选择模型。", { description: unavailableModel });
  }, [unavailableModel]);

  useEffect(() => {
    if (!cloudOnline) return;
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
  }, [runtime.conversations, snapshotRevision, cloudOnline, modelSettingsRevision, selectedConversation?.id, selectedHostId, workingDirectory]);

  useEffect(() => {
    if (!cloudOnline) return;
    if (runtime.cloud) setModelStatus("loading");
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
      setModelStatus("ready");
      const pending = pendingNewSessionModelRef.current;
      const createdConversation = createdConversationModelRef.current;
      const createdConversationIsCurrent = Boolean(createdConversation && selectedConversation
        && createdConversation.sessionId === selectedConversation.id);
      const currentMatchesCreatedSelection = Boolean(createdConversation && createdConversationIsCurrent && current
        && current?.providerId === createdConversation.selection.providerId
        && current.modelId === createdConversation.selection.modelId
        && current.thinkingLevel === createdConversation.selection.thinkingLevel);
      const preservedCreatedSelection = !runtime.cloud && createdConversation && selectedConversation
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
      // A disabled model still belongs to this session. Require an explicit replacement.
      const unavailable = runtime.cloud && preserved && !preservedOption;
      const initial = unavailable ? preserved : preserved && preservedOption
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
    }).catch((error: unknown) => {
      if (!active) return;
      setModelStatus("failed");
      toast.error("模型列表加载失败", { description: userFacingError(error, "请检查模型设置或远程主机连接。") });
    });
    return () => { active = false; };
  }, [runtime.conversations, runtime.cloud, cloudOnline, workingDirectory, selectedConversation?.id, selectedHostId,
    modelContextKey, modelSelectionContextKey, modelSettingsRevision, snapshotRevision, modelRefresh]);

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
        files: created ? previous[0].files : createFilePanelStore(filePlatform),
      };
      const recent = previous.filter((view) =>
        view.sessionId && view.key !== contextKey && view.runs.length > 0 && view.runs.at(-1)?.status !== "running",
      );
      return [current, ...recent.slice(0, RECENT_VIEW_LIMIT - 1)];
    });
    return () => { pendingCreation.current = undefined; };
  }, [contextKey, selectedConversation?.id, targetKey, filePlatform]);

  // Re-read persisted turns after reconnect. A turn may have finished while the client was offline.
  useEffect(() => {
    const conversation = selectedConversation;
    setHistoryFailed(false);
    if (!runtime.conversations || !conversation || !cloudOnline) {
      if (!cloudOnline) skipHistoryForSession.current = undefined;
      setHistoryLoading(false);
      return;
    }
    if (skipHistoryForSession.current === contextKey) {
      skipHistoryForSession.current = undefined;
      setHistoryLoading(false);
      return;
    }

    let active = true;
    const events: ConversationEvent[] = [];
    if (runtime.cloud) historyEvents.current = events;
    setHistoryLoading(true);
    void runtime.conversations.history(conversation.id, conversation.cwd, selectedHostId).then((history) => {
      if (!active) return;
      historyEvents.current = undefined;
      const restored = events.reduce(updateTranscript, history);
      if (runtime.cloud) acknowledge(contextKey, restored);
      setViews((previous) => {
        const [current, ...recent] = previous;
        if (current.key !== contextKey) return previous;
        return [{ ...current, runs: restored }, ...recent];
      });
    }).catch((reason: unknown) => {
      if (!active) return;
      if (runtime.cloud) setHistoryFailed(true);
      toast.error("无法加载对话历史", {
        description: userFacingError(reason, "请检查连接后重试。"),
      });
    }).finally(() => {
      if (active) {
        historyEvents.current = undefined;
        setHistoryLoading(false);
      }
    });
    return () => { active = false; historyEvents.current = undefined; };
  }, [runtime.cloud, runtime.conversations, contextKey, selectedConversation?.id, selectedConversation?.cwd,
    selectedHostId, snapshotRevision, historyRefresh, cloudOnline, acknowledge]);

  useEffect(() => runtime.cloud?.subscribe((change) => {
    if (change.type !== "snapshot") return;
    const live = change.active.find((item) => item.sessionId === activeSessionId.current);
    if (!live) return;
    const { sessionId, run } = live;
    acknowledge(contextKey, [run]);
    updateRuns((current) => updateTranscript(current, {
      type: "run", sessionId, runId: run.id, run, sequence: run.sequence,
    }));
  }), [runtime.cloud, updateRuns, acknowledge, contextKey]);

  useEffect(() => {
    if (!runtime.conversations) return;
    return runtime.conversations.subscribe((event) => {
      const current = event.sessionId === activeSessionId.current && event.hostId === selectedHostId;
      if (event.type === "run" && event.run.requestId) acknowledge(current ? contextKey : undefined, [event.run]);
      if (!current) return;
      if (event.type === "context_changed") return;
      historyEvents.current?.push(event);
      updateRuns((current) => updateTranscript(current, event));
      if (event.type === "run" && event.run.status !== "running") refreshAfterRun(fileStore, Boolean(runtime.files?.watchDirectory));
      if (event.type === "run" && event.run.status === "failed") {
        toast.error("本轮运行失败", { description: "请检查模型配置及运行日志。" });
      }
    });
  }, [runtime.conversations, runtime.files, selectedHostId, updateRuns, acknowledge, contextKey, fileStore]);

  async function submit(message: PromptInputMessage): Promise<void> {
    const prompt = message.text.trim();
    if (!prompt || !runtime.conversations || sendBlocked || status !== "ready" || submitting.current.has(contextKey)) return;
    const requestId = runtime.cloud ? newCloudRequestId() : undefined;
    submitting.current.set(contextKey, requestId);
    const pending: ConversationRun = { id: "", prompt, status: "running", steps: [], startedAt: Date.now() };
    let draftKey = contextKey;
    let conversation = selectedConversation;
    if (runtime.cloud) setDrafts((previous) => ({ ...previous, [contextKey]: { text: "" } }));
    updateRuns((current) => [...current, pending]);
    try {
      if (!conversation) {
        pendingCreation.current = pending;
        conversation = await runtime.conversations.create(selectedHostId ? undefined : projectId, selectedHostId, selectedHostId ? selectedCwd : undefined);
        // A slow create (e.g. over SSH) must not take focus back from another view.
        if (pendingCreation.current === pending) {
          if (modelSelection && !runtime.cloud) {
            createdConversationModelRef.current = { sessionId: conversation.id, selection: modelSelection };
          }
          activeSessionId.current = conversation.id;
          skipHistoryForSession.current = conversationKey(selectedHostId, conversation.cwd, conversation.id, projectId);
          draftKey = skipHistoryForSession.current;
          if (runtime.cloud) {
            const key = draftKey;
            setDrafts((previous) => previous[contextKey]?.text
              ? { ...previous, [key]: previous[contextKey], [contextKey]: { text: "" } }
              : previous);
          }
          onConversationCreated(conversation);
        }
      }
      await onStartTurn(conversation, prompt, selectedConversation ? undefined : modelSelection, requestId);
      if (requestId && submitting.current.get(contextKey) === requestId && activeSessionId.current === conversation.id) {
        // A replayed acknowledgement may have no new event on this socket.
        skipHistoryForSession.current = undefined;
        setHistoryRefresh((value) => value + 1);
      }
    } catch (reason) {
      if (requestId && submitting.current.get(contextKey) !== requestId) return;
      toast.error("发送消息失败", { description: userFacingError(reason, "请稍后重试。") });
      if (runtime.cloud) {
        // Another device can win the race. Keep its run and return only our unsent prompt to this draft.
        updateRuns((current) => current.filter((run) => run !== pending));
        setDrafts((current) => {
          const previous = current[draftKey]?.text ?? "";
          return { ...current, [draftKey]: {
            text: [message.text, previous].filter(Boolean).join("\n"),
            restored: requestId && conversation ? { requestId, previous } : undefined,
          } };
        });
        if (conversation && activeSessionId.current === conversation.id) {
          skipHistoryForSession.current = undefined;
          setHistoryRefresh((value) => value + 1);
        }
        setModelRefresh((value) => value + 1);
        return;
      }
      updateRuns((current) => current.map((run) => run === pending ? { ...run, id: `failed-${pending.startedAt}`, status: "failed" } : run));
    } finally {
      if (submitting.current.get(contextKey) === requestId) submitting.current.delete(contextKey);
    }
  }

  async function stop(): Promise<void> {
    if (!runtime.conversations) return;
    const runId = lastRun?.status === "running" ? lastRun.id : undefined;
    if (!runId || stopping === runId) return;
    setStopping(runId);
    try {
      await runtime.conversations.abort(runId);
    } catch (reason) {
      toast.error("停止任务失败", { description: userFacingError(reason, "请稍后重试。") });
    } finally {
      setStopping((id) => id === runId ? undefined : id);
    }
  }

  async function updateModelSelection(next: AgentModelSelection): Promise<void> {
    if (modelLocked) return;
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
    if (runtime.cloud) setSavingModel(contextKey);
    try {
      await runtime.conversations.setModelSettings(selectedConversation.id, workingDirectory, next, selectedHostId);
    } catch (reason) {
      if (previous && activeSessionId.current === selectedSessionId) {
        modelSelectionRef.current = previous;
        modelSelectionContextRef.current = modelSelectionContextKey;
        if (!selectedConversation) pendingNewSessionModelRef.current = { contextKey: modelContextKey, selection: previous };
        setModelSelection(previous);
      }
      if (runtime.cloud) setModelRefresh((value) => value + 1);
      toast.error("模型设置未保存", { description: userFacingError(reason, "请检查模型的登录状态后重试。") });
    } finally {
      if (runtime.cloud) setSavingModel((key) => key === contextKey ? undefined : key);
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
  const thinkingLevels: AgentThinkingLevel[] = currentModel?.supportedThinkingLevels ?? ["off"];
  const currentModelLabel = currentModel?.name || currentModel?.modelId || "请重新选择模型";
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
            {...(runtime.cloud ? {
              value: drafts[contextKey]?.text ?? "",
              onKeyDown: (event) => {
                if ((status !== "ready" || sendBlocked) && event.key === "Enter" && !event.shiftKey
                  && !event.nativeEvent.isComposing) event.preventDefault();
              },
              onChange: (event) => {
                const value = event.currentTarget.value;
                setDrafts((previous) => ({ ...previous, [contextKey]: { text: value } }));
              },
            } : {})}
            className="chat-text leading-[30px]"
            placeholder={historyLoading && !runs.length ? "正在加载对话..." : "今天帮你做些什么？"}
          />
          <PromptInputFooter>
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {conversationStarted && runs.length > 0 && contextUsage?.percent != null && (!runtime.cloud || currentModel)
                ? <ContextUsageIndicator usage={contextUsage} />
                : null}
              {runtime.cloud && !cloudOnline ? (
                <span role="status" className="text-xs text-muted-foreground">{snapshotRevision ? "云端重连中…" : "正在连接云端…"}</span>
              ) : historyFailed ? (
                <Button type="button" size="xs" variant="ghost" className="transition-none"
                  onClick={() => setHistoryRefresh((value) => value + 1)}>重新加载对话</Button>
              ) : runtime.cloud && modelStatus === "failed" ? (
                <Button type="button" size="xs" variant="outline" className="transition-none"
                  onClick={() => setModelRefresh((value) => value + 1)}>重新加载模型</Button>
              ) : runtime.cloud && modelStatus === "ready" && modelOptions.length === 0 ? (
                <Button type="button" size="xs" variant="outline" className="transition-none" onClick={onOpenModelSettings}>配置云端模型</Button>
              ) : null}
              {modelSelection && modelOptions.length > 0 ? (
                <Popover open={modelPickerOpen && !cloudBusy} onOpenChange={setModelPickerOpen}>
                  <PopoverTrigger
                    disabled={modelLocked}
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
                                    disabled={modelLocked}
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
                      <ThinkingLevelSlider
                        key={`${contextKey}:${modelSelection.providerId}:${modelSelection.modelId}`}
                        levels={thinkingLevels}
                        value={modelSelection.thinkingLevel}
                        disabled={modelLocked}
                        commitOnRelease={Boolean(runtime.cloud && selectedConversation)}
                        onChange={(level) => {
                          if (selectedConversation) void updateModelSelection({ ...modelSelection, thinkingLevel: level });
                          else setDraftLevelOverride(level);
                        }}
                      />
                    ) : null}
                  </PopoverContent>
                </Popover>
              ) : null}
              <div className="flex min-w-0 items-center gap-1">
              <PromptInputSubmit aria-label={status === "streaming" ? "停止任务" : "发送消息"} status={status} onStop={() => void stop()}
                disabled={status === "submitted" || (status === "ready" ? sendBlocked : !cloudOnline || stopping === lastRun?.id)} />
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
      {(conversationStarted || (runtime.files && fileScope)) && (
        <ConversationToolbar
          key={views[0].key}
          title={conversationStarted ? conversationTitle : undefined}
          conversation={activeConversation}
          fileStore={views[0].files}
          files={views[0].key === contextKey && runtime.files && fileScope
            ? { controls: runtime.files, scope: fileScope, projectName, cwd: workingDirectory, onReconnect: selectedHostId ? reconnectFiles : undefined }
            : undefined}
        />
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
                  <FileNavigationContext value={index === 0 && view.key === contextKey ? navigation : undefined}>
                    <Transcript runs={view.runs} plugins={toolCache.entries[view.targetKey]?.value?.plugins} />
                  </FileNavigationContext>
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
  disabled,
  commitOnRelease,
  onChange,
}: {
  levels: AgentThinkingLevel[];
  value: AgentThinkingLevel;
  disabled: boolean;
  commitOnRelease: boolean;
  onChange: (level: AgentThinkingLevel) => void;
}) {
  const [preview, setPreview] = useState<AgentThinkingLevel>();
  const display = preview ?? value;
  const selectedIndex = Math.max(0, levels.indexOf(display));
  const position = selectedIndex / (levels.length - 1);
  const sliderStyle = {
    "--thinking-fill-width": selectedIndex === 0 ? "0px" : `calc((100% - 18px) * ${position} + 9px)`,
  } as CSSProperties;

  return (
    <div className="border-t border-border/70 px-2.5 pt-2.5 pb-1">
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="text-muted-foreground">思考强度</span>
        <span className="font-medium text-foreground">{thinkingLevelLabel(display)}</span>
      </div>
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
          aria-valuetext={thinkingLevelLabel(display)}
          disabled={disabled}
          className="model-thinking-slider-input"
          onPointerDown={(event) => {
            if (!commitOnRelease) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setPreview(value);
          }}
          onPointerUp={(event) => {
            if (preview === undefined) return;
            const next = levels[Number(event.currentTarget.value)];
            setPreview(undefined);
            if (next && next !== value && !disabled) onChange(next);
          }}
          onLostPointerCapture={() => setPreview(undefined)}
          onChange={(event) => {
            const level = levels[Number(event.currentTarget.value)];
            if (preview !== undefined) setPreview(level);
            else if (level) onChange(level);
          }}
        />
      </div>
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
