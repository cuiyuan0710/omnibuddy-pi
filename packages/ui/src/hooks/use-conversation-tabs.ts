import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { toast } from "sonner";
import { createStore, useStore } from "zustand";
import type {
  AgentModelSelection, AgentThinkingLevel, ConversationRun, ConversationSummary, ConversationTabState, UiPreferences, UiRuntime, WorkspaceProject,
} from "@omnibuddy/contracts";
import { conversationDisplayTitle, DAILY_CONVERSATION_GROUP, isConversationRunning, type ConversationLists } from "@/stores/conversation-lists";
import { useShellStore } from "@/stores/shell-store";
import { createPromptUploads } from "@/features/agent/prompt-uploads";
import { joinPrompts, promptDocument, type PromptDocument } from "@/features/agent/prompt-document";

interface Draft {
  prompt: PromptDocument;
  forking?: boolean;
  compaction?: "checking" | "running";
  restored?: { requestId: string; previous: PromptDocument; attachmentIds: string[] };
  creating?: ConversationRun;
  model?: AgentModelSelection;
  savingModel?: boolean;
  thinkingLevel?: AgentThinkingLevel;
  awaitingModelConfirmation?: boolean;
}

function createDraft(text = "", uploads = createPromptUploads()) {
  // Keep editor tags and the original File objects only on the tab that queued them.
  const queued = new Map<string, { runId: string; prompt: PromptDocument; files: File[]; cwd: string; accepted?: boolean }>();
  return Object.assign(createStore<Draft>(() => ({ prompt: promptDocument(text) })), { uploads, queued });
}

export type ConversationDraftStore = ReturnType<typeof createDraft>;

// The tab and its composer exist before the host assigns a session ID.
function createTab({ projectId, sessionId }: ConversationTabState = {}) {
  return { projectId, sessionId, id: nanoid(), draft: createDraft() };
}

type Tab = ReturnType<typeof createTab> & {
  project?: WorkspaceProject;
  conversation?: ConversationSummary;
  firstPrompt?: string;
};

interface TabGroup {
  tabs: Tab[];
  activeIndex: number;
  welcome?: Tab;
}

// Keep the welcome composer usable without displaying or saving an open tab.
function emptyGroup(): TabGroup {
  return { tabs: [], activeIndex: 0, welcome: createTab() };
}

function pinOrder(tab: Tab, pins: UiPreferences["pinnedConversations"]) {
  // Stable sorting keeps the user's tab order within each section, independent of sidebar order.
  return tab.sessionId && pins[tab.projectId ?? DAILY_CONVERSATION_GROUP]?.includes(tab.sessionId) ? 0 : 1;
}

function removeTabs(group: TabGroup, pins: UiPreferences["pinnedConversations"], remove: (tab: Tab) => boolean): TabGroup {
  const tabs = group.tabs.filter((tab) => !remove(tab));
  if (tabs.length === group.tabs.length) return group;
  if (!tabs.length) return emptyGroup();
  const active = group.tabs[group.activeIndex];
  if (!remove(active)) return { tabs, activeIndex: tabs.indexOf(active) };
  // Select a neighbor in display order, keeping the original order for unpinning.
  const ordered = [...group.tabs].sort((a, b) => pinOrder(a, pins) - pinOrder(b, pins));
  const index = ordered.indexOf(active);
  const next = ordered.slice(index + 1).find((tab) => !remove(tab))
    ?? ordered.slice(0, index).reverse().find((tab) => !remove(tab))!;
  return { tabs, activeIndex: tabs.indexOf(next) };
}

export function useConversationTabs(runtime: UiRuntime, lists: ConversationLists, switchingEnvironment = false) {
  const scope = runtime.cloud?.environmentId ?? "local";
  const [group, setGroup] = useState<TabGroup>(() => {
    const saved = useShellStore.getState().conversationTabs[scope];
    return saved ? { tabs: saved.tabs.map(createTab), activeIndex: saved.activeIndex } : emptyGroup();
  });
  // Stopping a background tab must restore its own unsent messages, including any attachments.
  useEffect(() => runtime.conversations?.subscribe((event) => {
    if (event.type !== "queue" && event.type !== "run") return;
    const { sessionId, hostId, runId } = event;
    for (const { draft } of group.tabs) {
      if (!draft.queued.size) continue;
      const queue = event.type === "queue" ? event.queue : event.run.queue;
      if (event.type === "run" && event.undelivered?.length) {
        let restored = promptDocument();
        for (const { requestId } of event.undelivered) {
          const item = draft.queued.get(requestId);
          if (item?.runId !== runId) continue;
          restored = joinPrompts(restored, item.prompt);
          if (runtime.attachments && item.files.length) {
            draft.uploads.add({ controls: runtime.attachments, session: { sessionId, cwd: item.cwd }, hostId }, item.files);
          }
        }
        if (restored.content.size) draft.setState(({ prompt }) => ({ prompt: joinPrompts(restored, prompt), restored: undefined }));
      }
      for (const [id, item] of draft.queued) {
        if (item.runId !== runId) continue;
        if (queue?.some((message) => message.requestId === id)) item.accepted = true;
        else if (item.accepted || (event.type === "run" && event.run.status !== "running")) draft.queued.delete(id);
      }
    }
  }), [group.tabs, runtime.conversations, runtime.attachments]);
  // Dispose after React commits a tab removal, never inside a state updater or on a tab switch.
  const live = useRef(new Set<ConversationDraftStore["uploads"]>());
  useLayoutEffect(() => {
    const next = new Set((group.welcome ? [group.welcome] : group.tabs).map((tab) => tab.draft.uploads));
    for (const uploads of live.current) if (!next.has(uploads)) uploads.dispose();
    live.current = next;
  }, [group]);
  // Release before the cloud subscription disconnects. A StrictMode mount has no files yet.
  useLayoutEffect(() => () => {
    for (const uploads of live.current) if (uploads.items.getState().length) uploads.dispose();
  }, []);
  const projects = useStore(lists.projectList);
  const groups = useStore(lists.groups);
  const running = useStore(lists.runningSessions);
  const pins = useShellStore((state) => state.pinnedConversations);

  useEffect(() => {
    useShellStore.getState().setConversationTabs(scope, {
      tabs: group.tabs.map(({ projectId, sessionId }) => projectId || sessionId ? { projectId, sessionId } : { newChat: true }),
      activeIndex: group.activeIndex,
    });
  }, [scope, group]);

  const tabs = useMemo(() => group.tabs.map((tab) => {
    const project = projects.items.find((item) => item.id === tab.projectId) ?? tab.project;
    const list = groups[tab.projectId ?? DAILY_CONVERSATION_GROUP];
    const conversation = list?.items.find((item) => item.id === tab.sessionId) ?? tab.conversation;
    const isRunning = Boolean(conversation && isConversationRunning(running, conversation));
    const needsProject = Boolean(tab.projectId && !project);
    const needsSession = Boolean(tab.sessionId && !conversation);
    const needsConnection = Boolean(project?.hostId && !tab.project && !conversation && list?.status !== "loaded");
    const restoring = needsProject || needsSession || needsConnection || Boolean(conversation?.archived && !tab.conversation);
    const failed = needsProject ? projects.status === "error" : list?.status === "error" || list?.status === "unavailable";
    const missing = needsProject ? projects.status === "loaded" : needsSession && list?.status === "loaded";
    const title = needsSession
      ? project?.hostId ? "远程对话" : "正在恢复对话…"
      : conversationDisplayTitle(conversation, tab.firstPrompt);
    const order = pinOrder(tab, pins);
    return { ...tab, project, conversation, title, isRunning, restoring, failed, missing, order, isPinned: order === 0 };
  }).sort((a, b) => a.order - b.order), [group.tabs, projects, groups, running, pins]);
  const active = group.welcome ? { ...group.welcome, restoring: false, failed: false }
    : tabs.find((tab) => tab.id === group.tabs[group.activeIndex].id)!;

  // Only a successful catalog read can invalidate a saved ID. Live tabs keep a
  // fallback summary while the first turn is being written to the transcript.
  useEffect(() => {
    const missing = new Set(tabs.filter((tab) => tab.missing || tab.conversation?.archived).map((tab) => tab.id));
    if (missing.size) setGroup((current) => removeTabs(current, pins, (tab) => missing.has(tab.id)));
  }, [tabs, pins]);

  const connect = useCallback(async (project: WorkspaceProject) => {
    const ready = await lists.connectRemoteProject(project);
    if (!ready && lists.groups.getState()[project.id]?.status === "unavailable") {
      toast.error("无法恢复远程对话，请检查 SSH 主机设置");
    }
  }, [lists]);

  // Restoring a window must not initiate SSH connections for background tabs.
  useEffect(() => {
    if (switchingEnvironment || !active.project?.hostId || !active.restoring) return;
    const status = lists.groups.getState()[active.project.id]?.status;
    if (!status || status === "unavailable" || status === "error") void connect(active.project);
  }, [active.id, active.project, active.restoring, switchingEnvironment, lists, connect]);

  function retry() {
    if (active.projectId && !active.project) void lists.loadProjects();
    else if (active.project?.hostId) void connect(active.project);
    else void lists.load(active.project);
  }

  function activate(id: string) {
    setGroup((current) => {
      const activeIndex = current.tabs.findIndex((tab) => tab.id === id);
      return activeIndex < 0 || activeIndex === current.activeIndex ? current : { ...current, activeIndex };
    });
  }

  function move(id: string, targetId: string) {
    setGroup((current) => {
      const from = current.tabs.findIndex((tab) => tab.id === id);
      const to = current.tabs.findIndex((tab) => tab.id === targetId);
      if (from < 0 || to < 0 || from === to) return current;
      if (pinOrder(current.tabs[from], pins) !== pinOrder(current.tabs[to], pins)) return current;
      const tabs = [...current.tabs];
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      return { tabs, activeIndex: tabs.indexOf(current.tabs[current.activeIndex]) };
    });
  }

  const open = useCallback((project?: WorkspaceProject, conversation?: ConversationSummary, incoming?: ConversationDraftStore) => {
    const tab = { ...createTab({ projectId: project?.id, sessionId: conversation?.id }), project, conversation };
    if (incoming) tab.draft = incoming;
    setGroup((current) => {
      if (current.welcome) {
        const { prompt, creating } = current.welcome.draft.getState();
        if (prompt.content.size || current.welcome.draft.uploads.items.getState().length || creating) return { tabs: [current.welcome, tab], activeIndex: 1 };
        if (!project && !conversation && !incoming) return { tabs: [current.welcome], activeIndex: 0 };
      }
      const index = conversation
        ? current.tabs.findIndex((item) => item.projectId === project?.id && item.sessionId === conversation.id)
        : -1;
      if (index >= 0) return { ...current, activeIndex: index };
      return { tabs: [...current.tabs, tab], activeIndex: current.tabs.length };
    });
  }, []);

  // Async project selection and session creation must update their originating
  // tab, even if the user switched away or closed it while waiting.
  const update = useCallback((id: string, patch: Partial<Tab>) => {
    setGroup((current) => {
      // Selecting a project or sending the first prompt promotes the same composer.
      const source = current.welcome ? [current.welcome] : current.tabs;
      const index = source.findIndex((tab) => tab.id === id);
      if (index < 0) return current;
      const tab = source[index];
      if (patch.project && (tab.sessionId || tab.draft.getState().creating)) return current;
      if (patch.firstPrompt && patch.firstPrompt === tab.firstPrompt) return current;
      const tabs = [...source];
      tabs[index] = { ...tab, ...patch };
      return { tabs, activeIndex: current.activeIndex };
    });
  }, []);

  const setFirstPrompt = useCallback((prompt: string) => {
    update(active.id, { firstPrompt: prompt });
  }, [active.id, update]);

  const closeSession = useCallback((sessionId: string, projectId?: string) => {
    setGroup((current) => removeTabs(current, pins, (tab) => tab.sessionId === sessionId && tab.projectId === projectId));
  }, [pins]);

  const closeProject = useCallback((projectId: string) => {
    setGroup((current) => removeTabs(current, pins, (tab) => tab.projectId === projectId));
  }, [pins]);

  return {
    tabs, active, open, activate, move, retry, closeSession, closeProject, setFirstPrompt,
    close: (ids: string[]) => {
      const closed = new Set(ids);
      setGroup((current) => removeTabs(current, pins, (tab) => closed.has(tab.id)));
    },
    openDraft: (text: string) => {
      const draft = createDraft(text);
      open(undefined, undefined, draft);
      return draft;
    },
    selectProject: (project: WorkspaceProject, uploads = active.draft.uploads) => {
      if (project.id !== active.projectId) {
        // Carry the original text across projects without retaining paths from the previous workspace.
        const { prompt } = active.draft.getState();
        update(active.id, { project, projectId: project.id, draft: createDraft(prompt.textContent, uploads) });
      }
    },
    attachConversation: (conversation: ConversationSummary) => update(active.id, { conversation, sessionId: conversation.id }),
  };
}
