import { Activity, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type {
  AgentModelOption,
  AgentModelSelection,
  TurnPrompt,
  AgentThinkingLevel,
  AgentToolSettings,
  ContextUsageInfo,
  ConversationEvent,
  ConversationForkPoint,
  ConversationHistoryItem,
  ConversationRun,
  ConversationSummary,
  PromptDelivery,
  RunChanges,
  ThinkingLevelPreference,
  UiRuntime,
  WorkspaceProject,
  WorkspaceFileScope,
} from "@omnibuddy/contracts";
import { agentThinkingLevelLabel, newCloudRequestId } from "@omnibuddy/contracts";
import { Check, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "zustand";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import type { SettingsCache } from "@/components/app/settings/use-settings-cache";
import { ConversationMinimap } from "./conversation-minimap";
import { ConversationToolbar } from "./conversation-toolbar";
import { HistoryContent, HistorySkeleton } from "./history-content";
import { ChangesProvider } from "./turn-changes";
import { formatContextTokens, isConversationRun, promptLabel, trailingRun, updateTranscript } from "./transcript";
import { PromptInputSubmit } from "@/components/ai-elements/prompt-input";
import { CommandPrompt } from "./command-prompt";
import { EditUserMessage } from "./edit-user-message";
import { PromptAttachments } from "./prompt-attachments";
import { PromptDeliveryButton } from "./prompt-delivery-button";
import { PromptQueue } from "./prompt-queue";
import { exportConversation, parsePromptCommand } from "./prompt-commands";
import { joinPrompts, promptDocument, type PromptDocument } from "./prompt-document";
import { NewChatProjectBar } from "./new-chat-project-bar";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useShellStore } from "@/stores/shell-store";
import type { ConversationDraftStore } from "@/hooks/use-conversation-tabs";
import { useShortcuts } from "@/hooks/use-shortcut";
import { conversationDisplayTitle } from "@/stores/conversation-lists";
import { userFacingError } from "@/lib/user-facing-error";
import { createFilePanelStore, refreshAfterRun, refreshFiles, type FilePanelStore } from "./files/file-panel-state";

const Transcript = lazy(() => import("./transcript-run"));
const RECENT_VIEW_LIMIT = 3;
type ConversationView = { key: string; targetKey: string; sessionId?: string; history: ConversationHistoryItem[]; files: FilePanelStore };

function conversationKey(tabId: string, hostId?: string, cwd?: string, sessionId?: string, projectId?: string) {
  return JSON.stringify([tabId, hostId, cwd, sessionId, projectId]);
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
  tabId,
  draft,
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
  onFirstPrompt,
  onConversationCreated,
  onForkConversation,
  onStartTurn,
}: {
  runtime: UiRuntime;
  tabId: string;
  draft: ConversationDraftStore;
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
  onFirstPrompt: (prompt: string) => void;
  onConversationCreated: (conversation: ConversationSummary) => void;
  onForkConversation: (source: ConversationSummary, point: ConversationForkPoint) => Promise<void>;
  onStartTurn: (conversation: ConversationSummary, message: TurnPrompt, model?: AgentModelSelection, requestId?: string) => Promise<void>;
}) {
  const assistantFontSize = useShellStore((state) => state.assistantFontSize);
  const defaultThinkingLevel = useShellStore((state) => state.defaultThinkingLevel);
  const contextKey = conversationKey(tabId, selectedHostId, selectedConversation?.cwd ?? selectedCwd, selectedConversation?.id, projectId);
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
  const [views, setViews] = useState<ConversationView[]>(() => {
    const { creating } = draft.getState();
    return [{ key: contextKey, targetKey, sessionId: selectedConversation?.id, history: creating ? [creating] : [], files: createFilePanelStore(filePlatform) }];
  });
  const { history } = views[0];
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
  const updateHistory = useCallback((update: (items: ConversationHistoryItem[]) => ConversationHistoryItem[]) => {
    setViews((previous) => {
      const [current, ...recent] = previous;
      const next = update(current.history);
      return next === current.history ? previous : [{ ...current, history: next }, ...recent];
    });
  }, []);
  const lastRun = trailingRun(history);
  // A manual compaction after the last turn is not another user message.
  const latest = useMemo(() => lastRun ?? [...history].reverse().find(isConversationRun), [lastRun, history]);
  const [editTarget, setEditTarget] = useState<{ key: string; runId: string }>();
  const editing = editTarget?.key === contextKey && editTarget.runId === latest?.id;
  useEffect(() => {
    if (editTarget && !editing) setEditTarget(undefined);
  }, [editTarget, editing]);
  const status = lastRun?.status !== "running" ? "ready" : lastRun.id ? "streaming" : "submitted";
  const steerKeys = useShortcuts()["prompt.steer"].keys[0] === "Meta" ? "⌘ + Enter" : "Ctrl + Enter";
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const historyEvents = useRef<ConversationEvent[] | undefined>(undefined);
  const draftPrompt = useStore(draft, (state) => state.prompt);
  const hasAttachments = useStore(draft.uploads.items, (files) => files.length > 0);
  const draftText = draftPrompt.textContent.trim();
  const hasDraft = !!draftText || hasAttachments;
  const compaction = useStore(draft, (state) => state.compaction);
  const forking = useStore(draft, (state) => state.forking);
  const compacting = compaction === "running";
  const submitting = useRef(new Map<string, string | undefined>());
  const acknowledge = useCallback((accepted: Pick<ConversationRun, "requestId" | "inputs" | "queue">[], isCurrent = true) => {
    const includes = (id: string) => accepted.some((run) => run.requestId === id
      || run.queue?.some((item) => item.requestId === id) || run.inputs?.some((item) => item.requestId === id));
    for (const [source, id] of submitting.current) {
      if (id && includes(id)) submitting.current.delete(source);
    }
    if (!isCurrent) return;
    // An event or restored history can arrive after both HTTP attempts timed out.
    // Undo only our automatic draft restoration. Editing the text clears this marker.
    const receipt = draft.getState().restored;
    if (receipt && includes(receipt.requestId)) {
      draft.uploads.acknowledge(receipt.attachmentIds);
      draft.setState({ prompt: receipt.previous, restored: undefined });
    }
  }, [draft]);
  const [stopping, setStopping] = useState<string>();
  const [modelRefresh, setModelRefresh] = useState(0);
  const [modelOptions, setModelOptions] = useState<AgentModelOption[]>([]);
  const [modelStatus, setModelStatus] = useState<"loading" | "ready" | "failed">("loading");
  const baseSelection = useStore(draft, (state) => state.model);
  const savingModel = useStore(draft, (state) => state.savingModel);
  const draftLevelOverride = useStore(draft, (state) => state.thinkingLevel);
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
  const activeContext = useRef<string | undefined>(undefined);
  const onChangesApplied = useCallback((runId: string, state: RunChanges["state"]) => {
    if (activeContext.current !== contextKey || !selectedConversation) return;
    updateHistory((items) => updateTranscript(items, { type: "change_state", sessionId: selectedConversation.id, runId, state }));
  }, [contextKey, selectedConversation, updateHistory]);
  const skipHistoryForSession = useRef<string | undefined>(undefined);
  const workingDirectory = selectedCwd ?? selectedConversation?.cwd;
  const fileStore = views[0].files;
  const cloudBusy = Boolean(runtime.cloud && (status !== "ready" || !cloudOnline || historyLoading || historyFailed));
  const modelLocked = !!compaction || !!forking || cloudBusy || Boolean(runtime.cloud && modelStatus !== "ready");
  const modelUnavailable = runtime.cloud && (modelStatus !== "ready" || !currentModel);
  const stopDisabled = !cloudOnline || stopping === lastRun?.id;
  const editDisabled = !cloudOnline || historyLoading || historyFailed || !!compaction || !!forking || !!savingModel
    || status !== "ready" || (!!latest && stopping === latest.id);
  const submitDisabled = editing || !hasDraft || draftText === "/" || !!compaction || forking || historyLoading || historyFailed
    || Boolean(modelUnavailable && parsePromptCommand(draftText)?.name !== "/export")
    || status === "submitted" || (status === "streaming" ? !selectedConversation || stopDisabled : !cloudOnline);
  const submitLabel = compacting ? "正在压缩上下文" : status === "submitted" ? "正在发送消息"
    : status === "streaming" ? "停止任务" : "发送消息";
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
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void runtime.conversations!.getContextUsage(selectedConversation.id, workingDirectory, selectedHostId)
        .then((usage) => { if (request === revision) setContextUsage(usage); })
        .catch(() => { if (request === revision) setContextUsage(null); });
    };
    refresh();
    const unsubscribe = runtime.conversations.subscribe((event) => {
      if (event.sessionId !== selectedConversation.id || event.hostId !== selectedHostId) return;
      if (event.type === "context_changed" && event.compactions?.some((item) => !item.result)) return;
      if (event.type === "context_changed" || (event.type === "run" && event.run.status !== "running")) refresh();
    });
    return () => { revision++; unsubscribe(); };
  }, [runtime.conversations, snapshotRevision, cloudOnline, modelSettingsRevision, selectedConversation?.id, selectedHostId, workingDirectory]);

  useEffect(() => {
    if (!cloudOnline) {
      setModelStatus("loading");
      return;
    }
    if (!runtime.conversations || (selectedHostId && !workingDirectory)) {
      setModelOptions([]);
      draft.setState({ model: undefined, awaitingModelConfirmation: false });
      return;
    }
    let active = true;
    const { model: requestedModel } = draft.getState();
    void Promise.all([
      runtime.conversations.listModels(workingDirectory, selectedHostId),
      selectedConversation && workingDirectory
        ? runtime.conversations.getModelSettings(selectedConversation.id, workingDirectory, selectedHostId)
        : Promise.resolve(undefined),
    ]).then(([options, current]) => {
      if (!active) return;
      setModelOptions(options);
      setModelStatus("ready");
      const { model, awaitingModelConfirmation } = draft.getState();
      // A background refresh can overlap a save or return after a newer selection.
      if (draft.getState().savingModel || model !== requestedModel) return;
      // Local and SSH sessions can still report the default model while their first turn starts.
      const confirmed = current && model && current.providerId === model.providerId
        && current.modelId === model.modelId && current.thinkingLevel === model.thinkingLevel;
      const preserved = awaitingModelConfirmation && !confirmed ? model : current ?? model;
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
      draft.setState({ model: initial, awaitingModelConfirmation: awaitingModelConfirmation && !confirmed });
    }).catch((error: unknown) => {
      if (!active) return;
      setModelStatus("failed");
      toast.error("模型列表加载失败", { description: userFacingError(error, "请检查模型设置或远程主机连接。") });
    });
    return () => { active = false; };
  }, [runtime.conversations, runtime.cloud, cloudOnline, workingDirectory, selectedConversation?.id, selectedHostId,
    draft, modelSettingsRevision, snapshotRevision, modelRefresh]);

  // Restore the existing transcript and its decoded diagrams before the first paint.
  // Only keep settled views; a live run needs a fresh snapshot after switching back.
  useLayoutEffect(() => {
    const sessionId = selectedConversation?.id;
    activeContext.current = contextKey;
    activeSessionId.current = sessionId;
    setModelPickerOpen(false);
    setModelStatus("loading");
    const created = skipHistoryForSession.current === contextKey;
    const { creating } = draft.getState();
    setViews((previous) => {
      if (previous[0].key === contextKey) return previous;
      const current = previous.find((view) => view.key === contextKey) ?? {
        key: contextKey, targetKey, sessionId, history: created ? previous[0].history : creating ? [creating] : [],
        files: created ? previous[0].files : createFilePanelStore(filePlatform),
      };
      const recent = previous.filter((view) =>
        view.sessionId && view.key !== contextKey && view.history.length > 0 && trailingRun(view.history)?.status !== "running",
      );
      return [current, ...recent.slice(0, RECENT_VIEW_LIMIT - 1)];
    });
    return () => { activeContext.current = undefined; };
  }, [contextKey, selectedConversation?.id, targetKey, filePlatform, draft]);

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
      if (runtime.cloud) acknowledge(restored.filter(isConversationRun));
      setViews((previous) => {
        const [current, ...recent] = previous;
        if (current.key !== contextKey) return previous;
        return [{ ...current, history: restored }, ...recent];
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
    acknowledge([run]);
    updateHistory((current) => updateTranscript(current, {
      type: "run", sessionId, runId: run.id, run, sequence: run.sequence,
    }));
  }), [runtime.cloud, updateHistory, acknowledge]);

  useEffect(() => {
    if (!runtime.conversations) return;
    return runtime.conversations.subscribe((event) => {
      const current = event.sessionId === activeSessionId.current && event.hostId === selectedHostId;
      if (event.type === "run") acknowledge([event.run], current);
      if (event.type === "queue") acknowledge(event.queue, current);
      if (!current) return;
      if (event.type === "context_changed") {
        if (event.compactionError) toast.error("自动压缩上下文失败", {
          id: `compaction-${event.runId}`,
          description: userFacingError(event.compactionError, "请稍后使用 /compact 重试，或切换到上下文窗口更大的模型。"),
        });
        if (!event.compactions && !event.manualCompaction) return;
      }
      historyEvents.current?.push(event);
      updateHistory((current) => updateTranscript(current, event));
      if (event.type === "run" && event.run.replacesRunId && event.run.status === "running" && !event.run.steps.length) {
        refreshFiles(fileStore);
      } else if (event.type === "change_state" || (event.type === "run" && event.run.status !== "running")) {
        refreshAfterRun(fileStore, Boolean(runtime.files?.watchDirectory));
      }
      if (event.type === "run" && event.run.changeWarning) toast.warning(event.run.changeWarning, { id: "changes-" + event.runId });
      if (event.type === "run" && event.run.status === "failed") {
        toast.error("本轮运行失败", { description: "请检查模型配置及运行日志。" });
      }
    });
  }, [runtime.conversations, runtime.files, selectedHostId, updateHistory, acknowledge, contextKey, fileStore]);

  const forkFromReply = useCallback(async (point: ConversationForkPoint) => {
    if (!selectedConversation || draft.getState().forking) return;
    draft.setState({ forking: true });
    try {
      await onForkConversation(selectedConversation, point);
    } catch (error) {
      toast.error("无法从这里新建对话", { description: userFacingError(error, "请稍后重试。") });
    } finally {
      draft.setState({ forking: false });
    }
  }, [draft, selectedConversation, onForkConversation]);

  function blockWhileSavingModel() {
    if (!savingModel && !draft.getState().savingModel) return false;
    toast.info("模型设置正在保存，请稍后再试", { id: "model-saving" });
    return true;
  }

  async function resend(message: TurnPrompt) {
    if (!selectedConversation || !editing || editDisabled || submitting.current.has(contextKey)) {
      throw new Error("当前对话正在处理其他请求，请稍后重试。");
    }
    const requestId = runtime.cloud ? newCloudRequestId() : undefined;
    submitting.current.set(contextKey, requestId);
    try {
      // Leave the old turn on screen until the host has accepted the replacement.
      await onStartTurn(selectedConversation, message, undefined, requestId);
      if (requestId && submitting.current.get(contextKey) === requestId && activeContext.current === contextKey) {
        setHistoryRefresh((revision) => revision + 1);
      }
    } catch (error) {
      if (requestId && submitting.current.get(contextKey) !== requestId) return;
      if (activeContext.current === contextKey) {
        setHistoryRefresh((revision) => revision + 1);
        refreshFiles(fileStore);
      }
      throw error;
    } finally {
      if (submitting.current.get(contextKey) === requestId) submitting.current.delete(contextKey);
    }
  }

  async function submit(submitted: PromptDocument, mode: PromptDelivery = "followUp"): Promise<void> {
    if (editing) return;
    const prompt = submitted.textContent.trim();
    const files = draft.uploads.items.getState();
    if ((!prompt && !files.length) || prompt === "/" || !runtime.conversations || draft.getState().compaction || draft.getState().forking) return;
    if (submitting.current.has(contextKey)) {
      toast.info("上一条消息正在发送，请稍后再试。", { id: "prompt-submitting" });
      return;
    }
    const command = parsePromptCommand(prompt);
    if (command?.name !== "/export" && blockWhileSavingModel()) return;
    if (command) {
      if (status !== "ready" || historyLoading) {
        toast.info("请等当前操作完成后再使用命令。");
        return;
      }
      if (!cloudOnline || historyFailed) {
        toast.error("请先恢复连接并加载对话记录。");
        return;
      }
      if (!selectedConversation || !history.length) {
        toast.info("当前对话还没有消息。");
        return;
      }
      if (command.name === "/export") {
        try {
          exportConversation(selectedConversation, history, command.args);
          draft.setState({ prompt: promptDocument(), restored: undefined });
        } catch {
          toast.error("对话导出失败，请重试。");
        }
        return;
      }
      if (modelUnavailable) {
        toast.error("请先选择可用的模型再压缩上下文。");
        return;
      }
      // Track the originating tab even if the user switches conversations during preparation.
      const unsubscribe = runtime.conversations.subscribe((event) => {
        if (event.type === "manual_compaction_start" && event.sessionId === selectedConversation.id && event.hostId === selectedHostId) {
          draft.setState({ compaction: "running" });
        }
      });
      draft.setState({ prompt: promptDocument(), restored: undefined, compaction: "checking" });
      try {
        const result = await runtime.conversations.compact(
          selectedConversation.id, selectedConversation.cwd, command.args || undefined, selectedHostId,
        );
        if ("skipped" in result) {
          if (command.args && !draft.getState().prompt.content.size) draft.setState({ prompt: submitted });
          if (result.skipped === "too_short") {
            toast.info("暂时没有可压缩的旧消息", {
              description: "最近的对话会原样保留，只压缩更早的内容。再聊几轮后可以重试。",
            });
          } else if (result.skipped === "already_compacted") {
            toast.info("上下文已压缩", { description: "上次压缩后还没有新消息，可以直接继续聊天。" });
          } else {
            toast.info("当前对话还没有消息。");
          }
        }
      } catch (error) {
        if (command.args && !draft.getState().prompt.content.size) draft.setState({ prompt: submitted });
        toast.error("上下文压缩失败", { description: userFacingError(error, "未能生成对话摘要，请稍后重试。") });
      } finally {
        unsubscribe();
        draft.setState({ compaction: undefined });
      }
      return;
    }
    if (submitDisabled) return;
    let batch;
    try {
      batch = draft.uploads.take(currentModel?.imageInput);
    } catch (reason) {
      toast.info(userFacingError(reason, "请等附件上传完成后再发送。"));
      return;
    }
    const attachments = batch?.attachments;
    const running = status === "streaming" ? lastRun : undefined;
    const requestId = runtime.cloud || running ? newCloudRequestId() : undefined;
    submitting.current.set(contextKey, requestId);
    const pending: ConversationRun = { id: "", prompt, attachments, status: "running", steps: [], startedAt: Date.now() };
    let conversation = selectedConversation;
    draft.setState({ prompt: promptDocument(), restored: undefined, creating: conversation ? undefined : pending });
    if (!running) updateHistory((current) => [...current, pending]);
    try {
      if (!conversation) {
        conversation = await runtime.conversations.create(selectedHostId ? undefined : projectId, selectedHostId, selectedHostId ? selectedCwd : undefined, batch?.reservation);
        draft.setState({ creating: undefined, model: modelSelection, awaitingModelConfirmation: !runtime.cloud && !!modelSelection });
        // Keep the optimistic transcript only when its original tab is still visible.
        if (activeContext.current === contextKey) {
          activeSessionId.current = conversation.id;
          skipHistoryForSession.current = conversationKey(tabId, selectedHostId, conversation.cwd, conversation.id, projectId);
        }
        onConversationCreated(conversation);
      }
      if (running && requestId) {
        draft.queued.set(requestId, { runId: running.id, prompt: submitted, files: files.map((file) => file.file), cwd: conversation.cwd });
        await runtime.conversations.updateQueue(running.id, { action: "enqueue", mode, prompt, attachments, requestId });
      } else {
        await onStartTurn(conversation, { prompt, attachments }, selectedConversation ? undefined : modelSelection, requestId);
      }
      if (batch) draft.uploads.finish(true);
      if (runtime.cloud && requestId && submitting.current.get(contextKey) === requestId && activeSessionId.current === conversation.id) {
        // A replayed acknowledgement may have no new event on this socket.
        skipHistoryForSession.current = undefined;
        setHistoryRefresh((value) => value + 1);
      }
    } catch (reason) {
      if (!conversation) draft.setState({ creating: undefined });
      const acknowledged = !!requestId && submitting.current.get(contextKey) !== requestId;
      if (batch) draft.uploads.finish(acknowledged);
      if (acknowledged) return;
      if (requestId) draft.queued.delete(requestId);
      toast.error("发送消息失败", { description: userFacingError(reason, "请稍后重试。") });
      if (runtime.cloud || files.length || running) {
        // Return only the unsent draft, preserving anything typed while it was in flight.
        if (!running) updateHistory((current) => current.filter((item) => item !== pending));
        const { prompt: previous } = draft.getState();
        draft.setState({
          prompt: joinPrompts(submitted, previous),
          restored: requestId && conversation ? { requestId, previous, attachmentIds: attachments?.map(({ id }) => id) ?? [] } : undefined,
        });
        if (!runtime.cloud) return;
        if (conversation && activeSessionId.current === conversation.id) {
          skipHistoryForSession.current = undefined;
          setHistoryRefresh((value) => value + 1);
        }
        setModelRefresh((value) => value + 1);
        return;
      }
      updateHistory((current) => current.map((item) => item === pending ? { ...pending, id: `failed-${pending.startedAt}`, status: "failed" } : item));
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
    if (modelLocked || blockWhileSavingModel()) return;
    if (!selectedConversation || !workingDirectory || !runtime.conversations) {
      draft.setState({ model: next });
      return;
    }
    const previous = modelSelection;
    draft.setState({ model: next, savingModel: true });
    try {
      await runtime.conversations.setModelSettings(selectedConversation.id, workingDirectory, next, selectedHostId);
    } catch (reason) {
      if (previous && draft.getState().model === next) draft.setState({ model: previous });
      if (runtime.cloud) setModelRefresh((value) => value + 1);
      toast.error("模型设置未保存", { description: userFacingError(reason, "请检查模型的登录状态后重试。") });
    } finally {
      draft.setState({ savingModel: false });
    }
  }

  const conversationStarted = Boolean(selectedConversation || history.length > 0);
  const firstPrompt = promptLabel(history.find(isConversationRun));
  const conversationTitle = conversationDisplayTitle(selectedConversation, firstPrompt);
  useLayoutEffect(() => {
    if (views[0].key === contextKey && firstPrompt) onFirstPrompt(firstPrompt);
  }, [contextKey, views[0].key, firstPrompt, onFirstPrompt]);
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
      <div className="@container relative mx-auto w-full max-w-4xl">
        {!conversationStarted ? (
          <NewChatProjectBar
            projectName={projectName}
            remote={Boolean(selectedHostId)}
            runtime={runtime}
            onSelectProject={onSelectProject}
            onChooseRemoteHost={runtime.remoteHosts ? onChooseRemoteHost : undefined}
          />
        ) : null}
        {status === "streaming" && lastRun?.queue?.length && runtime.conversations ? (
          <PromptQueue key={lastRun.id} runId={lastRun.id} queue={lastRun.queue} controls={runtime.conversations}
            disabled={!cloudOnline || historyLoading || historyFailed || stopping === lastRun.id} />
        ) : null}
        <CommandPrompt
          key={contextKey}
          runtime={runtime}
          hostId={selectedHostId}
          projectId={projectId}
          fileScope={fileScope}
          cwd={workingDirectory}
          value={draftPrompt}
          onChange={(prompt) => draft.setState({ prompt, restored: undefined })}
          onAddFiles={(files) => {
            if (!runtime.attachments) return toast.error("当前环境不支持上传附件。");
            if (draft.getState().creating) return toast.info("对话正在创建，请稍后添加附件。");
            const session = selectedConversation && { sessionId: selectedConversation.id, cwd: selectedConversation.cwd };
            draft.uploads.add({ controls: runtime.attachments, session, hostId: selectedHostId }, files);
          }}
          attachments={<PromptAttachments uploads={draft.uploads} />}
          onSubmit={submit}
          onSteer={status === "streaming" ? (value) => void submit(value, "steer") : undefined}
          submitDisabled={submitDisabled}
          placeholder={historyLoading && !history.length ? "正在加载对话..."
            : status === "streaming" ? `Enter 排队，${steerKeys} 引导`
            : "今天帮你做些什么？/ 可以查看命令，@ 可以引用文件或文件夹"}
        >
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {conversationStarted && history.length > 0 && contextUsage?.percent != null && (!runtime.cloud || currentModel)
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
                      <Button type="button" variant="ghost" size="xs" className="h-8 min-w-0 max-w-56 shrink gap-1.5 self-center px-2 text-sm text-foreground dark:hover:bg-accent dark:aria-expanded:bg-accent" />
                    }
                  >
                    <span className="max-w-40 truncate">{currentModelLabel}</span>
                    {thinkingLevels.length > 1 ? <span className="shrink-0 @max-[24rem]:sr-only">· {thinkingLevelLabel(modelSelection.thinkingLevel)}</span> : null}
                    <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
                  </PopoverTrigger>
                  <PopoverContent
                    side="top" align="end" sideOffset={8}
                    className="corner-squircle relative isolate w-[min(18rem,calc(100vw-2rem))] overflow-hidden rounded-[var(--dialog-radius)] border-t border-foreground/5 bg-popover p-0 text-popover-foreground shadow-[0_12px_32px_-14px_rgb(0_0_0_/_0.24)] ring-0 gap-0 dark:border-white/15"
                  >
                    <Command className="h-auto rounded-none! bg-transparent p-0" shouldFilter>
                      <CommandInput placeholder="搜索模型或服务商" wrapperClassName="m-0 h-8! gap-2 rounded-none! border-0! bg-transparent! px-2 pt-2 shadow-none! dark:bg-transparent!" />
                      <ScrollArea className="h-48" contentProps={{ className: "px-1.5 py-1.5", style: { minWidth: 0 } }}>
                        <CommandList className="max-h-none overflow-visible">
                          <CommandEmpty>没有匹配的模型。</CommandEmpty>
                          {modelGroups.map((group, index) => (
                            <CommandGroup key={group.providerId} heading={group.providerName} className={`${index > 0 ? "mt-2" : ""} p-0 **:[[cmdk-group-heading]]:px-1.5`}>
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
                                    highlightSelected={false}
                                    className="corner-squircle gap-1.5 rounded-xl px-1.5 py-1 text-foreground/80 hover:bg-accent hover:text-accent-foreground data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[selected=true]:*:[svg]:text-accent-foreground"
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
                          else draft.setState({ thinkingLevel: level });
                        }}
                      />
                    ) : null}
                  </PopoverContent>
                </Popover>
              ) : null}
              {status === "streaming" && hasDraft ? (
                <PromptDeliveryButton
                  submitDisabled={submitDisabled}
                  stopDisabled={stopDisabled}
                  onSend={(mode) => void submit(draft.getState().prompt, mode)}
                  onStop={stop}
                />
              ) : (
                <PromptInputSubmit
                  title={submitLabel}
                  aria-label={submitLabel}
                  status={compacting ? "submitted" : status}
                  onStop={stop}
                  disabled={status === "streaming" ? stopDisabled : submitDisabled}
                />
              )}
            </div>
        </CommandPrompt>
      </div>
    </div>
  );
  return (
    <section
      aria-labelledby="agent-workspace-title"
      className="@container relative grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)]"
      style={{ "--chat-font-size": `${assistantFontSize}px` } as CSSProperties}
    >
      <ChangesProvider
        controls={runtime.conversations}
        session={selectedConversation}
        hostId={selectedHostId}
        store={fileStore}
        history={history}
        onApplied={onChangesApplied}
        disabled={editing || status !== "ready" || !cloudOnline || historyLoading || compacting}
      >
        <ConversationToolbar
          key={views[0].key}
          title={conversationStarted ? conversationTitle : undefined}
          conversation={activeConversation}
          fileStore={views[0].files}
          files={views[0].key === contextKey && runtime.files && fileScope
            ? { controls: runtime.files, scope: fileScope, projectName, cwd: workingDirectory, onReconnect: selectedHostId ? reconnectFiles : undefined }
            : undefined}
        />
        <div className="relative col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col pb-4">
          {views.map((view, index) => (
            <Activity key={view.key} mode={index === 0 && conversationStarted ? "visible" : "hidden"}>
              <Suspense
                fallback={
                  <div className="relative min-h-0 w-full flex-1">
                    <HistorySkeleton />
                  </div>
                }
              >
                <Conversation
                  contextRef={index === 0 ? activeConversation : undefined}
                  className="static min-h-0 w-full overflow-visible"
                  initial="instant"
                  resize="instant"
                  aria-label="对话记录"
                >
                  <HistoryContent
                    hasRuns={view.history.length > 0}
                    live={trailingRun(view.history)?.status === "running"}
                    minimap={<ConversationMinimap history={view.history} />}
                  >
                    <ConversationContent
                      scrollClassName="px-4"
                      className="mx-auto w-full max-w-4xl gap-6 px-0 pt-5 pb-8"
                    >
                      {view.history.length > 0 && (
                        <Transcript
                          history={view.history}
                          attachments={runtime.attachments}
                          conversation={index === 0 && view.key === contextKey ? selectedConversation : undefined}
                          edit={index === 0 && view.key === contextKey && selectedConversation && runtime.conversations
                            && latest?.id && !latest.id.startsWith("failed-") && (editing || !editDisabled) ? {
                              runId: latest.id,
                              open: () => setEditTarget({ key: contextKey, runId: latest.id }),
                              editor: editing && editTarget ? (
                                <EditUserMessage runtime={runtime} projectId={projectId} fileScope={fileScope}
                                  conversation={selectedConversation} run={latest} imageInput={currentModel?.imageInput}
                                  disabled={editDisabled || !!modelUnavailable}
                                  cancel={() => setEditTarget((current) => current === editTarget ? undefined : current)}
                                  send={resend} />
                              ) : undefined,
                            } : undefined}
                          onFork={index === 0 && view.key === contextKey && selectedConversation && status === "ready"
                            && !editing && !forking && !compaction && !savingModel && !historyLoading && !historyFailed && cloudOnline
                            ? forkFromReply : undefined}
                          plugins={toolCache.entries[view.targetKey]?.value?.plugins}
                          files={view.files}
                          cwd={index === 0 && view.key === contextKey && fileScope ? workingDirectory : undefined}
                          compacting={index === 0 && compacting && !!lastRun}
                        />
                      )}
                    </ConversationContent>
                    <ConversationScrollButton aria-label="回到最新消息" />
                  </HistoryContent>
                </Conversation>
              </Suspense>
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
      </ChangesProvider>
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
    <div className="mx-1.5 border-t border-border/70 p-2.5">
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
  const percent = Math.max(0, usage.percent ?? 0);
  const label = `${usage.estimated ? "约 " : ""}${formatContextTokens(usage.tokens ?? 0)} / ${formatContextTokens(usage.contextWindow)} tokens · ${percent.toFixed(0)}%`;
  const color = percent < 60 ? "stroke-muted-foreground" : percent < 85 ? "stroke-amber-500" : "stroke-destructive";
  const radius = 7;
  const circumference = 2 * Math.PI * radius;

  return (
    <div className="group relative h-8 shrink-0 text-sm/8">
      <svg width="20" height="20" viewBox="0 0 20 20" className="inline-block -rotate-90 align-middle" role="img" aria-label={label}>
        <circle cx="10" cy="10" r={radius} className="fill-none stroke-border" strokeWidth="2.5" />
        <circle
          cx="10"
          cy="10"
          r={radius}
          className={`fill-none ${color}`}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={`${(Math.min(percent, 100) / 100) * circumference} ${circumference}`}
        />
      </svg>
      <div className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground opacity-0 shadow-md group-hover:opacity-100">
        {label}
      </div>
    </div>
  );
}

function thinkingLevelLabel(level: string): string {
  return agentThinkingLevelLabel(level);
}
