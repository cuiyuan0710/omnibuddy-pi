import { createHash } from "node:crypto";
import { mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createAgentSession,
  SessionManager,
  type CreateAgentSessionResult,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";

/** Pi SDK host configuration kept out of UI and transport packages. */
export interface PiAgentHostOptions {
  /** Working directory used by the Pi session. */
  cwd: string;
  /** Pi agent root, stored inside the selected OmniBuddy home. */
  agentDir: string;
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

/** Create a persistent Pi session in the cwd's OmniBuddy-owned directory. */
export async function createPiSession(options: PiAgentHostOptions): Promise<CreateAgentSessionResult> {
  const sessionDir = getPiSessionDirectory(options);
  await Promise.all([
    mkdir(options.agentDir, { recursive: true }),
    mkdir(sessionDir, { recursive: true }),
  ]);
  return createAgentSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager: SessionManager.create(options.cwd, sessionDir),
  });
}

/** Create a persisted blank Pi session without resolving models or credentials. */
export async function createPiSessionRecord(options: PiAgentHostOptions): Promise<SessionInfo> {
  const sessionDir = getPiSessionDirectory(options);
  const manager = SessionManager.create(options.cwd, sessionDir);
  manager.appendSessionInfo("新对话");
  const sessions = await SessionManager.list(options.cwd, sessionDir);
  const created = sessions.find((session) => session.id === manager.getSessionId());
  if (!created) throw new Error("Pi session was created but could not be listed");
  return created;
}

/** List the persisted sessions for a single working directory. */
export function listPiSessions(options: PiAgentHostOptions): Promise<SessionInfo[]> {
  return SessionManager.list(options.cwd, getPiSessionDirectory(options));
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
