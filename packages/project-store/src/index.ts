import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WorkspaceProject } from "@omnibuddy/contracts";

function project(row: Record<string, unknown>): WorkspaceProject {
  return {
    id: String(row.id), name: String(row.name), path: String(row.path),
    ...(row.hostId ? { hostId: String(row.hostId) } : {}),
  };
}

/** One catalog per Desktop profile or Agent. Only Desktop has SSH bookmarks. */
export function openProjectStore(directory: string, host: "desktop" | "cloud") {
  const db = new DatabaseSync(join(directory, "catalog.sqlite"));
  const desktop = host === "desktop";
  // Keep the original cloud UNIQUE(path) constraint for older Agent images.
  const identity = desktop
    ? "hostId TEXT NOT NULL, pathKey TEXT NOT NULL, UNIQUE(hostId, pathKey)"
    : "UNIQUE(path)";
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
    ${identity}
  )`);
  const columns = desktop ? "id, name, path, hostId" : "id, name, path";
  const list = db.prepare(`SELECT ${columns} FROM projects WHERE hidden = 0 ORDER BY rowid`);
  const byId = db.prepare(`SELECT ${columns} FROM projects WHERE id = ? AND hidden = 0`);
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
    list: () => list.all().map(project),
    get(id: string) {
      const row = byId.get(id);
      if (!row) throw new Error("项目不存在。");
      return project(row);
    },
    findId(path: string, hostId?: string) {
      return byPath.get(...key(path, hostId))?.id as string | undefined;
    },
    open(name: string, path: string, hostId?: string) {
      const args = desktop ? [path, ...key(path, hostId)] : [path];
      return project(add.get(randomUUID(), name, ...args)!);
    },
    rename(id: string, name: string) {
      if (typeof name !== "string" || !name.trim()) throw new Error("项目名称不能为空。");
      if (!rename.run(name.trim(), id).changes) throw new Error("项目不存在。");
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
