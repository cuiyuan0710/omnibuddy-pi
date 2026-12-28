import { createStore } from "zustand";
import { nanoid } from "nanoid";
import { toast } from "sonner";
import {
  ATTACHMENT_CHUNK_BYTES, checkPromptFileLimits, promptImageType,
  type AgentAttachment, type AttachmentControls, type AttachmentDraft, type AttachmentSession,
} from "@omnibuddy/contracts";
import { userFacingError } from "@/lib/user-facing-error";

export interface PromptUpload {
  key: string;
  file: File;
  status: "queued" | "uploading" | "ready" | "failed";
  written: number;
  stored?: AgentAttachment;
}

interface Target {
  controls: AttachmentControls;
  hostId?: string;
  session?: AttachmentSession;
}

// Bound memory use across tabs, including background uploads.
const queue: (() => Promise<void>)[] = [];
let active = 0;
function pump() {
  while (active < 3 && queue.length) {
    active++;
    void queue.shift()!().finally(() => { active--; pump(); });
  }
}

export function encodeChunk(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取文件，请重新选择。"));
    reader.readAsDataURL(blob);
  });
}

function createLease({ controls, session, hostId }: Target) {
  let reservation: Promise<AttachmentDraft> | undefined;
  let draft: AttachmentDraft | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  function discard(input: AttachmentDraft, id?: string) {
    void controls.discard({ ...input, id }, hostId).catch(() => {
      toast.warning("未能立即清理未发送的附件，宿主将在草稿过期后重试。", { id: "attachment-cleanup" });
    });
  }

  return {
    get draft() { return draft; },
    reserve() {
      return reservation ??= controls.reserve(session, hostId).then((value) => {
        if (closed) discard(value);
        else {
          draft = value;
          heartbeat = setInterval(() => { void controls.touch(value, hostId).catch(() => {}); }, 30 * 60 * 1000);
        }
        return value;
      }).catch((error) => {
        reservation = undefined;
        throw error;
      });
    },
    remove(id: string) { if (draft && !closed) discard(draft, id); },
    close() {
      closed = true;
      clearInterval(heartbeat);
      if (draft) discard(draft);
    },
  };
}

/** Owned by the tab, independent of whether its composer is mounted. */
export function createPromptUploads() {
  const items = createStore<PromptUpload[]>(() => []);
  let lease: ReturnType<typeof createLease> | undefined;
  let target: Target | undefined;
  let sending: PromptUpload[] = [];
  let closed = false;

  function releaseIfEmpty() {
    if (!sending.length && !items.getState().length) {
      lease?.close();
      lease = target = undefined;
    }
  }

  function patch(key: string, change: Partial<PromptUpload>) {
    items.setState((list) => list.map((item) => item.key === key ? { ...item, ...change } : item), true);
  }

  function schedule({ file, key }: PromptUpload) {
    const batch = lease!;
    const { controls, hostId } = target!;
    const current = () => batch === lease && items.getState().some((item) => item.key === key);
    queue.push(async () => {
      if (!current()) return;
      patch(key, { status: "uploading" });
      let stored: AgentAttachment | undefined;
      try {
        const draft = await batch.reserve();
        if (!current()) return;
        stored = await controls.begin({ ...draft, name: file.name, size: file.size }, hostId);
        if (!current()) { batch.remove(stored.id); return; }
        patch(key, { stored });
        let offset = 0;
        while (offset < file.size) {
          const end = Math.min(file.size, offset + ATTACHMENT_CHUNK_BYTES);
          const data = await encodeChunk(file.slice(offset, end));
          if (!current()) return;
          offset = await controls.write({ ...draft, id: stored.id, offset, data }, hostId);
          if (!current()) return;
          if (offset !== end) throw new Error("附件上传不完整，请重试。");
          patch(key, { written: offset, status: offset === file.size ? "ready" : "uploading" });
        }
      } catch (error) {
        if (!current()) return;
        if (stored) batch.remove(stored.id);
        patch(key, { status: "failed", stored: undefined, written: 0 });
        toast.error(file.name + " 上传失败", { description: userFacingError(error, "检查连接后，点击附件旁的重试按钮。") });
      }
    });
    pump();
  }

  return {
    items,
    add(destination: Target, incoming: FileList | File[]) {
      if (closed || !incoming.length) return;
      const list = items.getState();
      const count = list.length + incoming.length;
      try {
        for (const file of incoming) checkPromptFileLimits(count, file.size, file.name);
      } catch (error) {
        toast.error("本次选择的附件均未添加", { description: (error as Error).message });
        return;
      }
      const accepted = Array.from(incoming, (file): PromptUpload => ({
        key: nanoid(), file, status: "queued", written: 0,
      }));
      target ??= destination;
      lease ??= createLease(destination);
      items.setState([...list, ...accepted], true);
      accepted.forEach(schedule);
    },
    retry(key: string) {
      const item = items.getState().find((item) => item.key === key);
      if (item?.status !== "failed") return;
      patch(key, { status: "queued" });
      schedule(item);
    },
    remove(key?: string) {
      const list = items.getState();
      const keep = list.filter((item) => key && item.key !== key);
      items.setState(keep, true);
      releaseIfEmpty();
      if (lease) for (const item of list) if (item.stored && !keep.includes(item)) lease.remove(item.stored.id);
    },
    take(imageInput?: boolean) {
      const list = items.getState();
      if (!list.length) return;
      if (sending.length) throw new Error("上一条消息还在发送，请稍后再试。");
      if (list.some((file) => file.status === "failed")) throw new Error("有附件上传失败，请重试或移除后再发送。");
      if (list.some((file) => file.status !== "ready") || !lease?.draft) throw new Error("附件还在上传，请等上传完成后再发送。");
      const attachments = list.map(({ stored }) => stored!);
      checkPromptFileLimits(attachments.length, attachments[0].size);
      if (imageInput === false && attachments.some(({ name }) => promptImageType(name))) throw new Error("当前模型不支持图片，请更换模型或移除图片。");
      sending = list;
      items.setState([], true);
      return { reservation: lease.draft, attachments };
    },
    finish(accepted: boolean) {
      if (!accepted && !closed && sending.length) items.setState([...sending, ...items.getState()], true);
      sending = [];
      releaseIfEmpty();
    },
    acknowledge(ids: string[]) {
      items.setState((list) => list.filter((item) => !item.stored || !ids.includes(item.stored.id)), true);
      releaseIfEmpty();
    },
    dispose() {
      closed = true;
      items.setState([], true);
      releaseIfEmpty();
    },
  };
}
