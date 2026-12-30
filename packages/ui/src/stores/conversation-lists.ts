import { createStore } from "zustand/vanilla";
import { toast } from "sonner";
import type {
  AgentModelSelection,
  AgentPrompt,
  ConversationControls,
  ConversationForkPoint,
  ConversationSummary,
  ConversationUpdate,
  UiRuntime,
  WorkspaceProject,
} from "@omnibuddy/contracts";

export const DAILY_CONVERSATION_GROUP = "daily";

type LoadStatus = "loading" | "connecting" | "loaded" | "error" | "unavailable";
type Group = { items: ConversationSummary[]; status: LoadStatus };
type ActiveTurn = { project?: WorkspaceProject; conversation: ConversationSummary; requestId?: string; runId?: string };

export function sameConversation(left: ConversationSummary, right?: ConversationSummary) {
  return left.id === right?.id && left.cwd === right.cwd && left.hostId === right.hostId;
}

export function conversationDisplayTitle(conversation?: ConversationSummary, firstPrompt?: string) {
  const name = conversation?.title.trim();
  return name && (conversation?.hasCustomTitle || name !== "新对话") ? name : firstPrompt?.trim() || "新对话";
}

export function listConversations(controls: ConversationControls, project?: WorkspaceProject) {
  if (!project) return controls.list();
  return project.hostId
    ? controls.list(undefined, project.hostId, project.path)
    : controls.list(project.id);
}

export async function connectRemoteHost(remoteHosts: UiRuntime["remoteHosts"], hostId: string): Promise<boolean> {
  const host = await remoteHosts?.connect(hostId);
  return host?.status === "connected" && host.runtimeStatus === "ready" && !host.hostKeyVerification;
}

// Run events identify a session within its host. The project captured at submit
// time determines which list to refresh, even after the user switches views.
function sessionKey(hostId: string | undefined, sessionId: string) {
  return JSON.stringify([hostId, sessionId]);
}

export function createConversationLists({ conversations: controls, projects, cloud, remoteHosts }: UiRuntime) {
  const projectList = createStore<{ items: WorkspaceProject[]; status: "loading" | "loaded" | "error" }>(
    () => ({ items: [], status: "loading" }),
  );
  const groups = createStore<Record<string, Group>>(() => ({}));
  const runningSessions = createStore<ReadonlyMap<string, string>>(() => new Map());
  const requests = new Map<string, symbol>();
  const remoteConnections = new Map<string, Promise<boolean>>();
  const active = new Map<string, ActiveTurn>();
  let projectRequest = 0;

  async function loadProjects() {
    const request = ++projectRequest;
    try {
      const items = await projects?.list() ?? [];
      if (request !== projectRequest) return;
      projectList.setState({ items, status: "loaded" });
      for (const project of items) {
        if (!project.hostId && !groups.getState()[project.id]) void load(project);
      }
    } catch {
      if (request !== projectRequest) return;
      projectList.setState({ status: "error" });
      toast.error("项目加载失败");
    }
  }

  function addProject(project: WorkspaceProject) {
    const { items } = projectList.getState();
    if (!items.some((item) => item.id === project.id)) projectList.setState({ items: [...items, project] });
    void load(project);
  }

  function publish(id: string, status: LoadStatus, items = groups.getState()[id]?.items ?? []) {
    groups.setState({ [id]: { items, status } });
  }

  function connectRemoteProject(project: WorkspaceProject): Promise<boolean> {
    const { hostId, id } = project;
    if (!hostId) return Promise.resolve(false);
    const pending = remoteConnections.get(id);
    if (pending) return pending;
    publish(id, "connecting");
    const operation = connectRemoteHost(remoteHosts, hostId).then((ready) => {
      if (!ready) {
        publish(id, "unavailable");
        return false;
      }
      return load(project);
    }).catch(() => {
      publish(id, "error");
      toast.error(`无法连接远程项目「${project.name}」`);
      return false;
    }).finally(() => remoteConnections.delete(id));
    remoteConnections.set(id, operation);
    return operation;
  }

  async function load(project?: WorkspaceProject): Promise<boolean> {
    const id = project?.id ?? DAILY_CONVERSATION_GROUP;
    if (!controls) {
      publish(id, "loaded", []);
      return false;
    }
    if (!groups.getState()[id]?.items.length) publish(id, "loading");
    const request = Symbol();
    requests.set(id, request);
    try {
      const saved = [...await listConversations(controls, project)];
      if (requests.get(id) !== request) return !!groups.getState()[id];
      // Pi creates the transcript lazily. An earlier read can still be missing
      // one or more conversations that were just started in this group.
      const pending: ConversationSummary[] = [];
      for (const turn of active.values()) {
        if (turn.project?.id !== project?.id) continue;
        const index = saved.findIndex((item) => sameConversation(item, turn.conversation));
        if (index < 0) pending.push(turn.conversation);
        else {
          // A cloud list refresh can arrive between session creation and the first message.
          const item = saved[index];
          const title = conversationDisplayTitle(item, turn.conversation.title);
          if (title !== item.title) saved[index] = { ...item, title };
        }
      }
      publish(id, "loaded", [...pending.reverse(), ...saved]);
      return true;
    } catch {
      if (requests.get(id) === request) {
        publish(id, "error");
        toast.error(project ? `无法加载「${project.name}」的对话` : "无法加载日常对话");
      }
      return false;
    } finally {
      if (requests.get(id) === request) requests.delete(id);
    }
  }

  async function fork(project: WorkspaceProject | undefined, source: ConversationSummary, point: ConversationForkPoint) {
    if (!controls) throw new Error("当前环境不支持从回复新建对话。");
    const result = await controls.fork(source.id, source.cwd, point, source.hostId);
    const id = project?.id ?? DAILY_CONVERSATION_GROUP;
    const items = groups.getState()[id]?.items ?? [];
    // The cloud can publish the new session before the request returns.
    publish(id, "loaded", [result, ...items.filter((item) => !sameConversation(item, result))]);
    if (requests.has(id)) void load(project);
    return result;
  }

  async function update(id: string, conversation: ConversationSummary, changes: ConversationUpdate) {
    if (!controls) throw new Error("当前环境不支持修改会话。");
    await controls.update(conversation.id, conversation.cwd, changes, conversation.hostId);
    const group = groups.getState()[id];
    if (!group) return;
    const patch = changes.title === undefined ? changes : { ...changes, hasCustomTitle: true };
    const turn = active.get(sessionKey(conversation.hostId, conversation.id));
    if (turn) turn.conversation = { ...turn.conversation, ...patch };
    publish(id, group.status, group.items.map((item) =>
      sameConversation(item, conversation) ? { ...item, ...patch } : item));
    // A read started before the write may still have the previous title or archive state.
    if (requests.has(id)) void load(projectList.getState().items.find((project) => project.id === id));
  }

  async function deleteConversation(id: string, conversation: ConversationSummary) {
    if (!controls) throw new Error("当前环境不支持删除会话。");
    await controls.remove(conversation.id, conversation.cwd, conversation.hostId);
    remove(id, new Set([conversation.id]));
  }

  function remove(id: string, deletedIds: Set<string>) {
    requests.delete(id);
    const items = groups.getState()[id]?.items ?? [];
    publish(id, "loaded", items.filter((item) => !deletedIds.has(item.id)));
  }

  function removeProject(id: string) {
    projectList.setState(({ items }) => ({ items: items.filter((item) => item.id !== id) }));
    requests.delete(id);
    const next = { ...groups.getState() };
    delete next[id];
    groups.setState(next, true);
    for (const [key, turn] of active) {
      if (turn.project?.id === id) active.delete(key);
    }
  }

  async function startTurn(
    project: WorkspaceProject | undefined,
    conversation: ConversationSummary,
    message: AgentPrompt,
    model?: AgentModelSelection,
    requestId?: string,
  ) {
    if (!controls) return;
    const { hostId, cwd, id: sessionId } = conversation;
    if (!cwd) throw new Error("请先选择一个工作目录。");
    const key = sessionKey(hostId, sessionId);
    if (active.has(key) || runningSessions.getState().has(key)) throw new Error("该对话正在运行中。");
    const id = project?.id ?? DAILY_CONVERSATION_GROUP;
    const group = groups.getState()[id];
    const items = group?.items ?? [];
    const existing = items.find((item) => sameConversation(item, conversation));
    const original = existing ?? conversation;
    const title = conversationDisplayTitle(original, message.prompt || message.attachments?.[0]?.name);
    const summary = original.title === title ? original : { ...original, title };
    const turn: ActiveTurn = { project, conversation: summary, requestId };
    active.set(key, turn);
    // The first optimistic row does not mean the saved tabs have finished loading.
    if (!existing) publish(id, group?.status ?? "loaded", [summary, ...items]);
    else if (existing !== summary) publish(id, group.status, items.map((item) => item === existing ? summary : item));
    try {
      const handle = await controls.startTurn({ sessionId, cwd, hostId, ...message, model, ...(requestId && { requestId }) });
      turn.runId = handle.runId;
    } catch (error) {
      // A matching stream event is also an acknowledgement, even if HTTP timed out.
      if (turn.runId) return;
      if (active.get(key) === turn) {
        active.delete(key);
        // Only roll back our own optimistic row. Preserve saved history and
        // allow a list request already in progress to finish normally.
        const group = groups.getState()[id];
        if (existing !== summary && group?.items.includes(summary)) {
          publish(id, group.status, existing
            ? group.items.map((item) => item === summary ? existing : item)
            : group.items.filter((item) => item !== summary));
        }
      }
      throw error;
    }
  }

  function subscribe() {
    // The header and the mobile workspace need these lists even with the sidebar closed.
    void loadProjects();
    void load();
    const unsubscribeCloud = cloud?.subscribe((change) => {
      if (change.type === "projects" || change.type === "snapshot") void loadProjects();
      if (change.type === "snapshot" || change.type === "sessions") {
        if (change.type === "snapshot" || !change.projectId) void load();
        for (const project of projectList.getState().items) {
          if (change.type === "snapshot" || project.id === change.projectId) void load(project);
        }
      }
    });
    const unsubscribe = controls?.subscribe((event) => {
      if (event.type !== "run") return;
      const key = sessionKey(event.hostId, event.sessionId);
      const turn = active.get(key);
      if (turn?.requestId && turn.requestId === event.run.requestId) turn.runId = event.runId;
      const running = event.run.status === "running";
      const previous = runningSessions.getState().get(key);
      if (!running && previous && previous !== event.runId) return;
      if (running ? previous !== event.runId : previous !== undefined) {
        const current = new Map(runningSessions.getState());
        if (running) current.set(key, event.runId);
        else current.delete(key);
        runningSessions.setState(current, true);
      }
      if (running) return;
      if (!turn || (turn.runId && turn.runId !== event.runId)) return;
      if (turn.requestId && event.run.requestId && turn.requestId !== event.run.requestId) return;
      active.delete(key);
      void load(turn.project);
    });
    return () => {
      projectRequest++;
      requests.clear();
      unsubscribeCloud?.();
      unsubscribe?.();
    };
  }

  function reconcile(running: { sessionId: string; run: { id: string; requestId?: string } }[]) {
    for (const { sessionId, run } of running) {
      const turn = active.get(sessionKey(undefined, sessionId));
      if (turn?.requestId && turn.requestId === run.requestId) turn.runId = run.id;
    }
    const current = new Map(running.map(({ sessionId, run }) => [sessionKey(undefined, sessionId), run.id]));
    runningSessions.setState(current, true);
    for (const [key, turn] of active) {
      const runId = current.get(key);
      if (!runId || (turn.runId && turn.runId !== runId)) active.delete(key);
    }
  }

  return {
    projectList, groups, runningSessions, load, loadProjects, publish, update, deleteConversation, remove, addProject, removeProject,
    connectRemoteProject, fork, startTurn, subscribe, reconcile,
  };
}

export function isConversationRunning(running: ReadonlyMap<string, string>, conversation: ConversationSummary) {
  return running.has(sessionKey(conversation.hostId, conversation.id));
}

export type ConversationLists = ReturnType<typeof createConversationLists>;
