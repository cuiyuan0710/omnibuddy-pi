import { createStore } from "zustand/vanilla";
import { toast } from "sonner";
import type {
  AgentModelSelection,
  ConversationControls,
  ConversationSummary,
  WorkspaceProject,
} from "@omnibuddy/contracts";

export const DAILY_CONVERSATION_GROUP = "daily";

type LoadStatus = "loading" | "connecting" | "loaded" | "error" | "unavailable";
type Group = { items: ConversationSummary[]; status: LoadStatus };
type ActiveTurn = { project?: WorkspaceProject; conversation: ConversationSummary; requestId?: string; runId?: string };

export function sameConversation(left: ConversationSummary, right?: ConversationSummary) {
  return left.id === right?.id && left.cwd === right.cwd && left.hostId === right.hostId;
}

export function listConversations(controls: ConversationControls, project?: WorkspaceProject) {
  if (!project) return controls.list();
  return project.hostId
    ? controls.list(undefined, project.hostId, project.path)
    : controls.list(project.id);
}

// Run events identify a session within its host. The project captured at submit
// time determines which list to refresh, even after the user switches views.
function sessionKey(hostId: string | undefined, sessionId: string) {
  return JSON.stringify([hostId, sessionId]);
}

export function createConversationLists(controls?: ConversationControls) {
  const groups = createStore<Record<string, Group>>(() => ({}));
  const runningSessions = createStore<ReadonlyMap<string, string>>(() => new Map());
  const requests = new Map<string, symbol>();
  const active = new Map<string, ActiveTurn>();

  function publish(id: string, status: LoadStatus, items = groups.getState()[id]?.items ?? []) {
    groups.setState({ [id]: { items, status } });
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
      const saved = await listConversations(controls, project);
      if (requests.get(id) !== request) return !!groups.getState()[id];
      // Pi creates the transcript lazily. An earlier read can still be missing
      // one or more conversations that were just started in this group.
      const pending = [...active.values()]
        .filter((turn) => turn.project?.id === project?.id)
        .map((turn) => turn.conversation)
        .filter((item) => !saved.some((other) => sameConversation(item, other)));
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

  function remove(id: string, deletedIds: Set<string>) {
    requests.delete(id);
    const items = groups.getState()[id]?.items ?? [];
    publish(id, "loaded", items.filter((item) => !deletedIds.has(item.id)));
  }

  function removeProject(id: string) {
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
    prompt: string,
    model?: AgentModelSelection,
    requestId?: string,
  ) {
    if (!controls) return;
    const { hostId, cwd, id: sessionId } = conversation;
    if (!cwd) throw new Error("请先选择一个工作目录。");
    const key = sessionKey(hostId, sessionId);
    if (active.has(key) || runningSessions.getState().has(key)) throw new Error("该对话正在运行中。");
    const id = project?.id ?? DAILY_CONVERSATION_GROUP;
    const items = groups.getState()[id]?.items ?? [];
    const existing = items.find((item) => sameConversation(item, conversation));
    const title = conversation.title && conversation.title !== "新对话" ? conversation.title : prompt;
    const summary = existing ?? { ...conversation, title };
    const turn: ActiveTurn = { project, conversation: summary, requestId };
    active.set(key, turn);
    if (!existing) publish(id, "loaded", [summary, ...items]);
    try {
      const handle = await controls.startTurn({ sessionId, cwd, hostId, prompt, model, ...(requestId && { requestId }) });
      turn.runId = handle.runId;
    } catch (error) {
      // A matching stream event is also an acknowledgement, even if HTTP timed out.
      if (turn.runId) return;
      if (active.get(key) === turn) {
        active.delete(key);
        // Only roll back our own optimistic row. Preserve saved history and
        // allow a list request already in progress to finish normally.
        const group = groups.getState()[id];
        if (!existing && group?.items.includes(summary)) {
          publish(id, group.status, group.items.filter((item) => item !== summary));
        }
      }
      throw error;
    }
  }

  function subscribe() {
    return controls?.subscribe((event) => {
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

  return { groups, runningSessions, load, publish, remove, removeProject, startTurn, subscribe, reconcile };
}

export function isConversationRunning(running: ReadonlyMap<string, string>, conversation: ConversationSummary) {
  return running.has(sessionKey(conversation.hostId, conversation.id));
}

export type ConversationLists = ReturnType<typeof createConversationLists>;
