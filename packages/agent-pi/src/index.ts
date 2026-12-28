import { createHash } from "node:crypto";
import { mkdir, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createAgentSession,
  SessionManager,
  type CreateAgentSessionResult,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";
import type { AgentModelSelection, ConversationHistoryItem } from "@omnibuddy/contracts";
import { readPiRuns } from "./transcript.js";
import { createOmniResourceLoader } from "../resources.mjs";

export { PiAgentRunner, type PiAgentOptionsResolver } from "./runner.js";
export { PiRunTranscript, piPromptTitle } from "./transcript.js";
export { isAgentNarrationMode } from "./narration.js";
export { PiModelSettings } from "../model-settings.mjs";
export {
  builtinSkillsDirectory,
  globalSkillDirectories,
  globalMcpConfigPath,
  globalSkillsDirectory,
  listGlobalSkills,
  piUserSkillsDirectory,
  readGlobalMcpConfig,
  readToolSettings,
  saveGlobalMcpConfig,
  setAgentPreamble,
  setCodemodeEnabled,
  setGlobalSkillEnabled,
  setNarrationMode,
  setPluginEnabled,
} from "../resources.mjs";

/** Pi SDK host configuration kept out of UI and transport packages. */
export interface PiAgentHostOptions {
  /** Working directory used by the Pi session. */
  cwd: string;
  /** Pi agent root, stored inside the selected application home. */
  agentDir: string;
  /** Host tool settings, Skills, and MCP root. Defaults to agentDir for existing SDK callers. */
  resourcesDir?: string;
  /** Read-only application-bundled Skills directory. */
  builtinSkillsDir?: string;
  /** Hosts that publish empty sessions create their file up front and only resume existing IDs. */
  persistEmptySessions?: boolean;
}

/** Lightweight metadata returned when a host reserves a session. */
export interface PiSessionRecord {
  id: string;
  cwd: string;
  name?: string;
  firstMessage: string;
  created: Date;
  modified: Date;
}

/**
 * Normalize a cwd before hashing so equivalent path spellings share one folder.
 * Windows paths are case-insensitive; separators and Unicode are normalized on
 * every platform. The lexical normalization also works after a project moved.
 */
export function normalizeSessionCwd(cwd: string): string {
  let normalized = resolve(cwd).replace(/\\/g, "/").normalize("NFC");
  if (process.platform === "win32") normalized = normalized.toLowerCase();
  return normalized;
}

/** The stable SHA-256 directory used by Pi for this working directory. */
export function getPiSessionDirectory({ cwd, agentDir }: PiAgentHostOptions): string {
  const cwdHash = createHash("sha256").update(normalizeSessionCwd(cwd), "utf8").digest("hex");
  return join(agentDir, "sessions", cwdHash);
}

/** Create a persistent Pi session in the cwd's application-owned directory. */
export async function createPiSession(options: PiAgentHostOptions): Promise<CreateAgentSessionResult> {
  const sessionDir = getPiSessionDirectory(options);
  await Promise.all([
    mkdir(options.agentDir, { recursive: true }),
    mkdir(sessionDir, { recursive: true }),
  ]);
  process.env.PI_CODING_AGENT_DIR = options.resourcesDir ?? options.agentDir;
  const resources = await createOmniResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    resourcesDir: options.resourcesDir ?? options.agentDir,
    builtinSkillsDir: options.builtinSkillsDir,
  });
  return createAgentSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager: SessionManager.create(options.cwd, sessionDir),
    ...resources,
  });
}

/** Reserve a Pi session without resolving models or credentials. */
export async function createPiSessionRecord(
  options: PiAgentHostOptions,
  sessionId?: string,
  initial?: { createdAt: number; model?: AgentModelSelection },
): Promise<PiSessionRecord> {
  const sessionDir = getPiSessionDirectory(options);
  await Promise.all([
    mkdir(options.agentDir, { recursive: true }),
    mkdir(sessionDir, { recursive: true }),
  ]);
  const manager = SessionManager.create(options.cwd, sessionDir, sessionId ? { id: sessionId } : undefined);
  const header = manager.getHeader();
  if (!header) throw new Error("无法创建 Pi 会话。");
  const now = new Date(initial?.createdAt ?? header.timestamp);
  if (options.persistEmptySessions) {
    // Pi normally delays the first write until there is a message. Save its own
    // header so other clients can discover the session without a synthetic turn.
    const file = manager.getSessionFile();
    if (!file) throw new Error("无法创建 Pi 会话文件。");
    if (initial?.model) {
      manager.appendModelChange(initial.model.providerId, initial.model.modelId);
      manager.appendThinkingLevelChange(initial.model.thinkingLevel);
    }
    const entries = [{ ...header, timestamp: now.toISOString() }, ...manager.getEntries()];
    await writeFile(file, entries.map((entry) => JSON.stringify(entry) + "\n").join(""), { flag: "wx" });
  }
  return {
    id: manager.getSessionId(),
    cwd: manager.getCwd(),
    name: "新对话",
    created: now,
    modified: now,
    firstMessage: "",
  };
}

/** Resolve a single session by its Pi header, without loading other transcript bodies. */
export function findPiSessionFile(options: PiAgentHostOptions, id: string) {
  return SessionManager.findById(options.cwd, id, getPiSessionDirectory(options));
}

/** List the persisted sessions for a single working directory. */
export async function listPiSessions(options: PiAgentHostOptions): Promise<SessionInfo[]> {
  const sessions = await SessionManager.list(options.cwd, getPiSessionDirectory(options));
  const sessionsById = new Map<string, SessionInfo>();
  for (const session of sessions) {
    const existing = sessionsById.get(session.id);
    if (!existing
      || session.messageCount > existing.messageCount
      || (session.messageCount === existing.messageCount
        && session.modified.getTime() > existing.modified.getTime())) {
      sessionsById.set(session.id, session);
    }
  }
  return [...sessionsById.values()].sort((left, right) => right.modified.getTime() - left.modified.getTime());
}

/** Remove one saved Pi session without touching other sessions in the cwd. */
export async function removePiSession(options: PiAgentHostOptions, sessionId: string): Promise<void> {
  const sessions = await SessionManager.list(options.cwd, getPiSessionDirectory(options));
  await Promise.all(sessions.filter((session) => session.id === sessionId).map((session) => unlink(session.path)));
}

/** Read the active branch in model output order. */
export async function listPiSessionMessages(
  options: PiAgentHostOptions,
  sessionId: string,
): Promise<ConversationHistoryItem[]> {
  const sessionDir = getPiSessionDirectory(options);
  const info = (await SessionManager.list(options.cwd, sessionDir)).find((session) => session.id === sessionId);
  if (!info) return [];

  const manager = SessionManager.open(info.path, sessionDir, options.cwd);
  return readPiRuns(manager.getBranch());
}

/** List sessions stored in all cwd-hash subdirectories of this Pi agent root. */
export async function listAllPiSessions(agentDir: string): Promise<SessionInfo[]> {
  const sessionsRoot = join(agentDir, "sessions");
  let entries;
  try {
    entries = await readdir(sessionsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const sessionDirectories = entries
    .filter((entry) => entry.isDirectory() && /^[a-f\d]{64}$/i.test(entry.name))
    .map((entry) => join(sessionsRoot, entry.name));
  const groups = await Promise.all(sessionDirectories.map((sessionDir) => SessionManager.listAll(sessionDir)));
  return groups.flat().sort((left, right) => right.modified.getTime() - left.modified.getTime());
}

/** Remove only Pi JSONL files for a cwd, retaining any unrelated files. */
export async function removePiSessionsForCwd(options: PiAgentHostOptions): Promise<void> {
  const sessionDir = getPiSessionDirectory(options);
  let entries;
  try {
    entries = await readdir(sessionDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => unlink(join(sessionDir, entry.name))));
  try {
    await rmdir(sessionDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTEMPTY") {
      throw error;
    }
  }
}
