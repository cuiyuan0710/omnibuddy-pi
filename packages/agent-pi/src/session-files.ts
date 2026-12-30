import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import type { PiAgentHostOptions } from "./index.js";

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

/** Pi timestamps activity using messages. A copy can be newer than every message in it. */
export function sortPiSessions(sessions: SessionInfo[]) {
  for (const item of sessions) {
    if (item.parentSessionPath && item.modified < item.created) item.modified = item.created;
  }
  return sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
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
  return sortPiSessions([...sessionsById.values()]);
}
