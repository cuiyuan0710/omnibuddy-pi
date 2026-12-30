import { mkdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager, type FileEntry, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { ConversationForkPoint, ConversationSummary, SessionAttachmentStore } from "@omnibuddy/contracts";
import type { PiAgentHostOptions } from "./index.js";
import { findPiSessionFile, getPiSessionDirectory } from "./session-files.ts";
import { escapeAttribute, piBranchAttachments, piForkEntries } from "./transcript.ts";

export interface ForkDestination {
  /** Includes archived conversations and user-defined titles in this group. */
  list(): Promise<ConversationSummary[]>;
  attachments: SessionAttachmentStore;
  /** Daily conversations get their own workspace. Project conversations share the project. */
  dailyRoot?: string;
}

function splitTitle(title: string) {
  const text = title.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  const suffix = / \(([1-9]\d*)\)$/.exec(text);
  const number = Number(suffix?.[1]);
  const numbered = suffix && Number.isSafeInteger(number) && number >= 2;
  // Keep space for the number under the 255-character rename limit.
  const base = (numbered ? text.slice(0, suffix.index) : text).slice(0, 236).trimEnd();
  return { base: base || "新对话", number: numbered ? number : 1 };
}

function nextTitle(source: ConversationSummary, group: ConversationSummary[]) {
  const { base } = splitTitle(source.title);
  let highest = 1;
  for (const item of group) {
    const candidate = splitTitle(item.title);
    if (candidate.base === base) highest = Math.max(highest, candidate.number);
  }
  return base + " (" + (highest + 1) + ")";
}

function relocateAttachments(entries: SessionEntry[], copies: Awaited<ReturnType<SessionAttachmentStore["copy"]>>) {
  if (!copies.length) return;
  const rewrite = (text: string) => {
    for (const { sourceId, sourcePath, id, path } of copies) {
      text = text.replaceAll('path="' + escapeAttribute(sourcePath) + '" id="' + sourceId + '"',
        () => 'path="' + escapeAttribute(path) + '" id="' + id + '"');
      text = text.replaceAll(sourcePath, () => path);
    }
    return text;
  };
  for (const entry of entries) {
    if (entry.type === "compaction" || entry.type === "branch_summary") entry.summary = rewrite(entry.summary);
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const message = entry.message;
    if (typeof message.content === "string") message.content = rewrite(message.content);
    else for (const part of message.content) if (part.type === "text") part.text = rewrite(part.text);
  }
}

// Avoid assembling a second full transcript string when history includes images.
function* sessionLines(entries: FileEntry[]) {
  for (const entry of entries) yield JSON.stringify(entry) + "\n";
}

async function createFork(
  options: PiAgentHostOptions, sessionId: string, point: ConversationForkPoint, destination: ForkDestination,
): Promise<ConversationSummary> {
  const sourceFile = findPiSessionFile(options, sessionId);
  if (!sourceFile) throw new Error("会话不存在或与工作目录不匹配。");
  const source = SessionManager.open(sourceFile, getPiSessionDirectory(options), options.cwd);
  const header = source.getHeader();
  if (header?.id !== sessionId || header.cwd !== options.cwd) throw new Error("会话不存在或与工作目录不匹配。");
  const entries = piForkEntries(source.getBranch(), point);
  // Pi replaces its manager when forking. Use a private in-memory manager so the
  // active session stays intact and no partial copy appears in the sidebar.
  const branch = SessionManager.inMemory(options.cwd, undefined, [header, ...entries]);
  branch.createBranchedSession(entries[entries.length - 1].id);
  const id = branch.getSessionId();
  const { dailyRoot, attachments } = destination;
  const cwd = dailyRoot ? join(dailyRoot, id) : options.cwd;
  const dir = getPiSessionDirectory({ agentDir: options.agentDir, cwd });
  const target = SessionManager.create(cwd, dir, { id, parentSession: sourceFile });
  const file = target.getSessionFile();
  const targetHeader = target.getHeader();
  if (!file || !targetHeader) throw new Error("无法创建新对话。");
  const group = await destination.list();
  const original = group.find((item) => item.id === sessionId && item.cwd === options.cwd);
  if (!original) throw new Error("找不到原对话，请刷新后重试。");
  const title = nextTitle(original, group);
  branch.appendSessionInfo(title);
  const history = branch.getEntries();
  const temp = file + ".tmp";
  if (dailyRoot) {
    await mkdir(dailyRoot, { recursive: true });
    await mkdir(cwd);
  }
  try {
    await mkdir(dir, { recursive: true });
    const copies = await attachments.copy({ sessionId, cwd: options.cwd }, { sessionId: id, cwd }, piBranchAttachments(history));
    relocateAttachments(history, copies);
    await writeFile(temp, sessionLines([targetHeader, ...history]), { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    attachments.remove(id, cwd);
    if (dailyRoot) {
      await rmdir(dir).catch(() => {});
      await rmdir(cwd).catch(() => {});
    }
    throw error;
  }
  const createdAt = Date.parse(targetHeader.timestamp);
  return { id, cwd, title, createdAt, modifiedAt: createdAt };
}

// Two clients can fork different members of the same numbered family concurrently.
const pending = new Map<string, Promise<ConversationSummary>>();

export async function forkPiSession(
  options: PiAgentHostOptions, sessionId: string, point: ConversationForkPoint, destination: ForkDestination,
) {
  const key = destination.dailyRoot ?? getPiSessionDirectory(options);
  const create = () => createFork(options, sessionId, point, destination);
  const task = (pending.get(key) ?? Promise.resolve()).then(create, create);
  pending.set(key, task);
  try {
    return await task;
  } finally {
    if (pending.get(key) === task) pending.delete(key);
  }
}
