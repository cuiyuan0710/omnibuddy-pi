import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { PreparedAttachments, PromptQueueAction, QueuedPrompt } from "@omnibuddy/contracts";

type NativeMessage = ReturnType<AgentSession["agent"]["peekQueuedMessages"]>[number];
export type PrepareQueuedFiles = (message: QueuedPrompt) => Promise<PreparedAttachments>;

// Pi peeks only the next batch, with steering taking precedence. Read both lists
// synchronously without persisting any settings or letting the loop drain between operations.
function peekQueues(agent: AgentSession["agent"]) {
  const { steeringMode, followUpMode } = agent;
  agent.steeringMode = agent.followUpMode = "all";
  try {
    const first = agent.peekQueuedMessages();
    agent.clearSteeringQueue();
    const followUp = agent.peekQueuedMessages();
    const steer = first[0] === followUp[0] ? [] : first;
    for (const item of steer) agent.steer(item);
    return { steer, followUp };
  } finally {
    agent.steeringMode = steeringMode;
    agent.followUpMode = followUpMode;
  }
}

/** Pi owns delivery. Keep the original UI prompt and attachment lifetime with the native message. */
export function createPiPromptQueue(
  session: AgentSession,
  aborted: () => boolean,
  publish: (queue: QueuedPrompt[]) => void,
  format: (prompt: string, files?: PreparedAttachments["files"]) => { text: string; images?: ImageContent[] },
  prepare?: PrepareQueuedFiles,
) {
  const pending = new Map<NativeMessage, { prompt: QueuedPrompt; discard?: () => void }>();
  let closed = false;
  // The host can acknowledge a run before Pi has finished binding its extensions.
  let start!: () => void;
  let writes = new Promise<void>((resolve) => { start = resolve; });

  function report() {
    const prompts = Array.from(pending.values(), (item) => item.prompt);
    publish([...prompts.filter((p) => p.mode === "steer"), ...prompts.filter((p) => p.mode === "followUp")]);
  }

  function checkActive() {
    if (closed || aborted() || !session.isStreaming) throw new Error("当前任务已结束，请重新发送。");
  }

  // AgentSession only exposes clearQueue(). Restore the same expanded objects to
  // the public Agent queues, preserving images and avoiding a second pass through input hooks.
  function edit(target: NativeMessage, promote: boolean) {
    const { agent } = session;
    const { steer, followUp } = peekQueues(agent);
    if (!steer.includes(target) && !followUp.includes(target)) {
      throw new Error("这条消息已开始处理。");
    }
    session.clearQueue();
    for (const message of steer) if (message !== target) agent.steer(message);
    if (promote) agent.steer(target);
    for (const message of followUp) if (message !== target) agent.followUp(message);
  }

  async function apply(action: PromptQueueAction) {
    checkActive();
    if (action.action !== "enqueue") {
      const entry = [...pending].find(([, item]) => item.prompt.requestId === action.messageId);
      if (!entry) throw new Error("这条消息已处理或移除。");
      const [native, item] = entry;
      const promote = action.action === "steer";
      if (promote && item.prompt.mode === "steer") return;
      edit(native, promote);
      pending.delete(native);
      if (promote) pending.set(native, { ...item, prompt: { ...item.prompt, mode: "steer" } });
      report();
      if (!promote) item.discard?.();
      return;
    }

    const { requestId, prompt, attachments, mode } = action;
    if ([...pending.values()].some((item) => item.prompt.requestId === requestId)) return;
    const input = { requestId, prompt, attachments, mode };
    let prepared: PreparedAttachments | undefined;
    if (attachments?.length) {
      if (!prepare) throw new Error("当前环境不支持附件。");
      prepared = await prepare(input);
      checkActive();
    }
    const { text, images } = format(prompt, prepared?.files);
    const result = mode === "steer" ? await session.steer(text, images) : await session.followUp(text, images);
    if (result !== "queued") throw new Error("输入已由扩展处理，未加入队列。");
    const native = peekQueues(session.agent)[mode].at(-1);
    if (!native || native.role !== "user" || pending.has(native)) throw new Error("未能确认消息入队，请检查对话记录。");
    try {
      checkActive();
      prepared?.commit();
    } catch (error) {
      edit(native, false);
      throw error;
    }
    pending.set(native, { prompt: input, discard: prepared?.discard });
    report();
  }

  return {
    start,
    updateQueue(action: PromptQueueAction) {
      const operation = writes.then(() => apply(action));
      writes = operation.catch(() => {});
      return operation;
    },
    delivered(message: NativeMessage) {
      const item = pending.get(message);
      if (!item) return;
      pending.delete(message);
      return item.prompt;
    },
    async close() {
      closed = true;
      start();
      await writes;
      if (!pending.size) return;
      session.clearQueue();
      for (const item of pending.values()) {
        try { item.discard?.(); }
        catch (error) { console.warn("Unable to remove an undelivered attachment", error); }
      }
      pending.clear();
    },
  };
}
