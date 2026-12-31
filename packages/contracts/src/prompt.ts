/** Opaque host identifiers. Client requests never specify a storage path. */
export interface AgentAttachment {
  id: string;
  name: string;
  size: number;
}

/** Internal to the host and its runner. Never accepted from IPC or HTTP. */
export interface PreparedAttachments {
  files: (AgentAttachment & { path: string; image?: { mimeType: string; data: string } })[];
  commit(): void;
  /** Release committed uploads if the queued message never reached the agent. */
  discard(): void;
}

export interface AgentPrompt {
  prompt: string;
  attachments?: AgentAttachment[];
}

/** Only a new turn can replace a previous one. "none" skips the dialog only for unchanged or already undone runs. */
export interface TurnPrompt extends AgentPrompt {
  edit?: { runId: string; files: "undo" | "keep" | "none" };
}

export function parseTurnPrompt(prompt: unknown, files: unknown, edit: unknown): TurnPrompt {
  const message = parseAgentPrompt(prompt, files);
  if (edit === undefined) return message;
  if (!edit || typeof edit !== "object") throw new Error("编辑消息参数无效。");
  const { runId, files: action } = edit as Record<string, unknown>;
  if (typeof runId !== "string" || !runId || (action !== "undo" && action !== "keep" && action !== "none")) {
    throw new Error("编辑消息参数无效。");
  }
  return { ...message, edit: { runId, files: action } };
}

export type PromptDelivery = "steer" | "followUp";

export interface QueuedPrompt extends AgentPrompt {
  requestId: string;
  mode: PromptDelivery;
}

export type PromptQueueAction =
  | ({ action: "enqueue" } & QueuedPrompt)
  | { action: "remove" | "steer"; messageId: string };

export function parsePromptQueueAction(input: PromptQueueAction): PromptQueueAction {
  if (input?.action === "enqueue" && (input.mode === "steer" || input.mode === "followUp")
    && typeof input.requestId === "string" && input.requestId) {
    return { action: "enqueue", mode: input.mode, requestId: input.requestId, ...parseAgentPrompt(input.prompt, input.attachments) };
  }
  if ((input?.action === "remove" || input?.action === "steer") && typeof input.messageId === "string" && input.messageId) {
    return { action: input.action, messageId: input.messageId };
  }
  throw new Error("消息队列操作无效。");
}

export interface AttachmentDraft {
  sessionId: string;
  draftId: string;
}

export interface AttachmentSession {
  sessionId: string;
  cwd: string;
}

/** Host-only storage operations. Paths stay inside the host when copying history. */
export interface SessionAttachmentStore {
  copy(source: AttachmentSession, target: AttachmentSession, files: AgentAttachment[]): Promise<{
    sourceId: string; sourcePath: string; id: string; path: string;
  }[]>;
  remove(sessionId: string, cwd: string): void;
}

export interface AttachmentControls {
  reserve(session?: AttachmentSession, hostId?: string): Promise<AttachmentDraft>;
  begin(input: AttachmentDraft & { name: string; size: number }, hostId?: string): Promise<AgentAttachment>;
  write(input: AttachmentDraft & { id: string; offset: number; data: string }, hostId?: string): Promise<number>;
  discard(input: AttachmentDraft & { id?: string }, hostId?: string): Promise<void>;
  touch(input: AttachmentDraft, hostId?: string): Promise<void>;
  read(input: AttachmentSession & { id: string; offset: number; end: number }, hostId?: string): Promise<string>;
}

export const ATTACHMENT_METHODS = ["reserve", "begin", "write", "discard", "touch", "read"] as const satisfies readonly (keyof AttachmentControls)[];
export const MAX_PROMPT_FILES = 8;
const MAX_PROMPT_FILE_MB = 10;
export const MAX_PROMPT_BYTES = MAX_PROMPT_FILE_MB * 1024 * 1024;
export const ATTACHMENT_CHUNK_BYTES = 512 * 1024;

export function checkPromptFileLimits(count: number, size: number, name?: string) {
  if (count > MAX_PROMPT_FILES) throw new Error(`每条消息最多添加 ${MAX_PROMPT_FILES} 个附件，本次添加后将有 ${count} 个。`);
  if (size === 0) throw new Error("无法添加空文件。");
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("附件信息不完整，请刷新页面或重启客户端后重新添加附件。");
  if (size > MAX_PROMPT_BYTES) throw new Error(`${name ? `“${name}”` : "附件"}超过了单个文件 ${MAX_PROMPT_FILE_MB} MB 的限制。`);
}

export function promptImageType(name: string) {
  const ext = /\.(png|jpe?g|gif|webp|bmp)$/i.exec(name)?.[1].toLowerCase();
  return ext ? "image/" + (ext === "jpg" ? "jpeg" : ext) : undefined;
}

export const attachmentPolicy = { checkPromptFileLimits, promptImageType, chunkBytes: ATTACHMENT_CHUNK_BYTES };

export function parseAgentPrompt(prompt: unknown, files: unknown): AgentPrompt {
  if (files !== undefined && !Array.isArray(files)) throw new Error("附件列表无效。");
  if (typeof prompt !== "string" || (!prompt.trim() && !files?.length)) throw new Error("请填写消息或添加附件。");
  if (!files?.length) return { prompt };
  const ids = new Set<string>();
  const attachments = files.map((file): AgentAttachment => {
    const { id, name, size } = file ?? {};
    checkPromptFileLimits(files.length, size);
    if (typeof id !== "string" || !id || ids.has(id) || typeof name !== "string" || !name) throw new Error("附件信息无效。");
    ids.add(id);
    return { id, name, size };
  });
  return { prompt, attachments };
}
