import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, rmdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ConversationSummary, ConversationUpdate, WorkspaceProject } from "@omnibuddy/contracts";

export function isProjectId(value: string): boolean {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

function projectName(value: string) {
  if (typeof value !== "string" || !value.trim()) throw new Error("项目名称不能为空。");
  const name = value.trim();
  if (name.length > 255 || /[\x00-\x1f\x7f]/u.test(name)) throw new Error("项目名称不能包含控制字符或超过 255 个字符。");
  return name;
}

function project(row: Record<string, unknown>): WorkspaceProject {
  return {
    id: String(row.id), name: String(row.name), path: String(row.path),
    ...(row.hostId ? { hostId: String(row.hostId) } : {}),
  };
}

// Keep user edits separate from Pi's append-only history and its generated title.
function conversationMetadata(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_metadata (
    cwd TEXT NOT NULL, sessionId TEXT NOT NULL, title TEXT, archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (cwd, sessionId)
  )`);
  const read = db.prepare("SELECT title, archived FROM conversation_metadata WHERE cwd = ? AND sessionId = ?");
  const write = db.prepare(`INSERT INTO conversation_metadata (cwd, sessionId, title, archived)
    VALUES ($cwd, $id, $title, COALESCE($archived, 0))
    ON CONFLICT(cwd, sessionId) DO UPDATE SET
      title = COALESCE($title, title), archived = COALESCE($archived, archived)`);
  const remove = db.prepare("DELETE FROM conversation_metadata WHERE cwd = ? AND sessionId = ?");

  return {
    apply(summary: ConversationSummary): ConversationSummary {
      const row = read.get(summary.cwd, summary.id);
      if (!row) return summary;
      return {
        ...summary,
        ...(row.title ? { title: String(row.title), hasCustomTitle: true } : {}),
        archived: Boolean(row.archived),
      };
    },
    update(id: string, cwd: string, changes: ConversationUpdate) {
      if (!changes || (changes.title === undefined && changes.archived === undefined)) {
        throw new Error("会话更新参数无效。");
      }
      const { title, archived } = changes;
      if (title !== undefined && (typeof title !== "string" || !title.trim() || title.trim().length > 255
        || /[\x00-\x1f\x7f]/u.test(title.trim()))) {
        throw new Error("会话名称需为 1 到 255 个字符，且不能包含控制字符。");
      }
      if (archived !== undefined && typeof archived !== "boolean") throw new Error("归档状态无效。");
      write.run({ $cwd: cwd, $id: id, $title: title?.trim() ?? null, $archived: archived === undefined ? null : Number(archived) });
    },
    remove(id: string, cwd: string) {
      remove.run(cwd, id);
    },
  };
}

/** One catalog per Desktop profile, cloud Agent or SSH worker. */
export function openProjectStore(directory: string, host: "desktop" | "cloud" | "ssh") {
  const db = new DatabaseSync(join(directory, "catalog.sqlite"));
  const desktop = host === "desktop";
  const identity = desktop
    ? "hostId TEXT NOT NULL, pathKey TEXT NOT NULL, UNIQUE(hostId, pathKey)"
    : "UNIQUE(path), UNIQUE(name)";
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
    ${identity}
  )`);
  const columns = desktop ? "id, name, path, hostId" : "id, name, path";
  const list = db.prepare(`SELECT ${columns} FROM projects WHERE hidden = 0 ORDER BY rowid`);
  const byId = db.prepare(`SELECT ${columns} FROM projects WHERE id = ? AND hidden = 0`);
  // A removed cloud project can be reopened by its display name.
  const byName = db.prepare("SELECT id, path FROM projects WHERE name = ?");
  const byPath = db.prepare(`SELECT id FROM projects WHERE hidden = 0 AND ${desktop ? "hostId = ? AND pathKey" : "path"} = ?`);
  const insert = desktop
    ? "INSERT INTO projects (id, name, path, hostId, pathKey) VALUES (?, ?, ?, ?, ?)"
    : "INSERT INTO projects (id, name, path) VALUES (?, ?, ?)";
  const add = db.prepare(`${insert} ON CONFLICT(${desktop ? "hostId, pathKey" : "path"})
    DO UPDATE SET hidden = 0 RETURNING ${columns}`);
  const rename = db.prepare("UPDATE projects SET name = ? WHERE id = ? AND hidden = 0");
  const hide = db.prepare("UPDATE projects SET hidden = 1 WHERE id = ? AND hidden = 0");

  function key(path: string, hostId = "") {
    if (!desktop) return [path];
    // Local Windows paths are case insensitive. SSH workspaces always use POSIX paths.
    return [hostId, !hostId && process.platform === "win32" ? path.toLowerCase() : path];
  }

  return {
    db,
    conversations: conversationMetadata(db),
    list: () => list.all().map(project),
    get(id: string) {
      const row = byId.get(id);
      if (!row) throw new Error("项目不存在。");
      return project(row);
    },
    findId(path: string, hostId?: string) {
      return byPath.get(...key(path, hostId))?.id as string | undefined;
    },
    open(name: string, path: string, hostId?: string, id: string = randomUUID()) {
      const args = desktop ? [path, ...key(path, hostId)] : [path];
      return project(add.get(id, name, ...args)!);
    },
    openWorkspace(root: string, value: string) {
      if (desktop) throw new Error("远程项目必须由远程主机创建。");
      const name = projectName(value);
      const existing = byName.get(name);
      if (existing && host === "ssh") throw new Error("同名项目已存在，请从远程项目列表中打开。");
      const id = existing ? String(existing.id) : randomUUID();
      const path = join(root, id);
      if (existing) {
        if (!isProjectId(id) || existing.path !== path || realpathSync(path) !== path || !statSync(path).isDirectory()) {
          throw new Error("项目工作目录无效。");
        }
        return project(add.get(id, name, path)!);
      }
      mkdirSync(path);
      try {
        return project(add.get(id, name, path)!);
      } catch (error) {
        // Only undo the empty directory created by this request.
        rmdirSync(path);
        throw error;
      }
    },
    rename(id: string, name: string) {
      const label = projectName(name);
      const existing = !desktop && byName.get(label);
      if (existing && existing.id !== id) throw new Error("同名项目已存在。");
      if (!rename.run(label, id).changes) throw new Error("项目不存在。");
    },
    remove(id: string) {
      if (!hide.run(id).changes) throw new Error("项目不存在。");
    },
    importBookmarks(bookmarks: WorkspaceProject[]) {
      const write = db.prepare(insert);
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { id, name, path, hostId } of bookmarks) write.run(id, name, path, ...key(path, hostId));
        db.exec("PRAGMA user_version = 1; COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}
