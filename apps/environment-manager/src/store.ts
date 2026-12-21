import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export type Operation = "start" | "stop" | "rebuild" | "remove";
export interface Release {
  image: string;
  imageId: string;
  webOrigin: string;
}
interface Recovery {
  source: Release;
  operation: "upgrade" | "rollback";
}
export interface Environment {
  id: string;
  userId: string;
  name: string;
  image: string;
  imageId: string | null;
  webOrigin: string | null;
  previous: string | null;
  recovery: string | null;
  upgradingSince: number | null;
  lastUpgradeError: string | null;
  generation: number;
  desired: "running" | "stopped" | "removed";
  status: "starting" | "ready" | "stopping" | "stopped" | "rebuilding" | "removing" | "failed";
  containerId: string | null;
  error: string | null;
}

/** Single-host control records. The host directory and service name are derived from id. */
export function openStore(file: string, webOrigin: string) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS environments (
    id TEXT PRIMARY KEY, userId TEXT NOT NULL, name TEXT NOT NULL, image TEXT NOT NULL,
    generation INTEGER NOT NULL, desired TEXT NOT NULL, status TEXT NOT NULL,
    containerId TEXT, error TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS environment_quota_projects (
    projectId INTEGER PRIMARY KEY AUTOINCREMENT,
    environmentId TEXT NOT NULL UNIQUE,
    configured INTEGER NOT NULL DEFAULT 0
  )`);
  // Keep our project IDs outside the range commonly assigned by host operators.
  db.exec(`INSERT INTO sqlite_sequence(name, seq)
    SELECT 'environment_quota_projects', 1000000
    WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='environment_quota_projects')`);
  // Preserve IDs and the existing SQLite volume on the first cloud upgrade.
  const columns = db.prepare("PRAGMA table_info(environments)").all().map((column) => column.name);
  for (const name of ["imageId", "webOrigin", "previous", "recovery", "upgradingSince", "lastUpgradeError"]) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE environments ADD COLUMN ${name} ${name === "upgradingSince" ? "INTEGER" : "TEXT"}`);
  }
  const list = db.prepare("SELECT * FROM environments ORDER BY rowid");
  const one = db.prepare("SELECT * FROM environments WHERE id = ?");
  const quotaProject = db.prepare("SELECT projectId, configured FROM environment_quota_projects WHERE environmentId = ?");
  const insertQuotaProject = db.prepare("INSERT INTO environment_quota_projects (environmentId) VALUES (?)");
  const get = (id: string) => one.get(id) as unknown as Environment | undefined;
  const insert = db.prepare(`INSERT INTO environments (id, userId, name, image, webOrigin, generation, desired, status)
    VALUES (?, ?, ?, ?, ?, 1, 'running', 'starting')`);
  const change = db.prepare(`UPDATE environments SET desired=?, status=?, image=?, generation=?, error=NULL,
    webOrigin=?, imageId=?, previous=?, lastUpgradeError=NULL, recovery=NULL, upgradingSince=NULL
    WHERE id=?`);
  const replace = db.prepare(`UPDATE environments SET image=?, imageId=?, webOrigin=?, recovery=?,
    upgradingSince=?, lastUpgradeError=?, generation=generation+1, status='rebuilding', error=NULL
    WHERE id=? AND generation=? AND desired='running'`);
  // A command received during a Docker call takes precedence over the previous observation.
  const observe = db.prepare(`UPDATE environments SET status=?, containerId=?, error=?, imageId=COALESCE(?, imageId),
    previous=?, recovery=CASE WHEN ?='ready' THEN NULL ELSE recovery END,
    upgradingSince=CASE WHEN ?='ready' THEN NULL ELSE upgradingSince END
    WHERE id=? AND generation=? AND desired=?`);
  const remove = db.prepare("DELETE FROM environments WHERE id=? AND desired='removed'");
  return {
    list: () => list.all() as unknown as Environment[],
    get,
    quotaProject(environmentId: string) {
      const existing = quotaProject.get(environmentId) as { projectId: number; configured: number } | undefined;
      if (existing) return { projectId: existing.projectId, configured: existing.configured === 1 };
      // Removing an environment keeps its data. Never recycle the project ID.
      const assigned = insertQuotaProject.run(environmentId);
      return { projectId: Number(assigned.lastInsertRowid), configured: false };
    },
    markQuotaConfigured(environmentId: string) {
      db.prepare("UPDATE environment_quota_projects SET configured=1 WHERE environmentId=?").run(environmentId);
    },
    create(userId: string, name: string, image: string) {
      const id = `env-${randomUUID()}`;
      insert.run(id, userId, name, image, webOrigin);
      return get(id)!;
    },
    command(env: Environment, op: Operation, image: string) {
      const desired = op === "remove" ? "removed" : op === "stop" ? "stopped" : "running";
      const status = op === "remove" ? "removing" : op === "stop" ? "stopping"
        : op === "rebuild" ? "rebuilding" : "starting";
      const rebuild = op === "rebuild";
      change.run(desired, status, rebuild ? image : env.image, env.generation + Number(rebuild),
        rebuild ? webOrigin : env.webOrigin, rebuild ? null : env.imageId, rebuild ? null : env.previous, env.id);
      return get(env.id)!;
    },
    upgrade(env: Environment, source: Release, next: Release, operation: Recovery["operation"] = "upgrade") {
      replace.run(next.image, next.imageId, next.webOrigin, JSON.stringify({ source, operation }), Date.now(), null,
        env.id, env.generation);
      return get(env.id)!;
    },
    restore(env: Environment, error: string) {
      if (!env.recovery || !env.upgradingSince) throw new Error("Missing rollback version");
      const { source: old } = JSON.parse(env.recovery) as Recovery;
      replace.run(old.image, old.imageId, old.webOrigin, null, null, error, env.id, env.generation);
    },
    observed(env: Environment, status: Environment["status"], containerId: string | null, error: string | null = null,
      imageId: string | null = null) {
      if (status !== env.status || containerId !== env.containerId || error !== env.error || (imageId && imageId !== env.imageId)) {
        // Commit history only on success. A repeated batch rollback must not roll forward again.
        let previous = env.previous;
        if (status === "ready" && env.recovery) {
          const { source, operation } = JSON.parse(env.recovery) as Recovery;
          previous = operation === "upgrade" ? JSON.stringify(source) : null;
        }
        observe.run(status, containerId, error, imageId, previous, status, status, env.id, env.generation, env.desired);
      }
    },
    forget: (env: Environment) => remove.run(env.id),
    close: () => db.close(),
  };
}

export type EnvironmentStore = ReturnType<typeof openStore>;
