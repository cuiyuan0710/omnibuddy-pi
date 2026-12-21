import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CloudWriteRequest } from "@omnibuddy/contracts";

export class RequestConflict extends Error {}

const retention = 24 * 60 * 60 * 1000;

/** One active Agent per catalog. Claim a write before any Pi or filesystem side effect. */
export function createRequestLedger(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS cloud_requests (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, created INTEGER NOT NULL, reply TEXT
  );
  CREATE INDEX IF NOT EXISTS cloud_requests_created ON cloud_requests(created)`);
  const claim = db.prepare("INSERT OR IGNORE INTO cloud_requests (id,digest,created) VALUES (?,?,?)");
  const lookup = db.prepare("SELECT digest,reply FROM cloud_requests WHERE id=?");
  const finish = db.prepare("UPDATE cloud_requests SET reply=? WHERE id=?");
  const prune = db.prepare("DELETE FROM cloud_requests WHERE created<?");
  const pending = new Map<string, Promise<unknown>>();
  let nextCleanup = 0;

  return async function execute(path: string, { requestId, args }: CloudWriteRequest, operation: () => Promise<unknown>) {
    if (typeof requestId !== "string" || !/^[a-f0-9]{32}$/.test(requestId)) throw new Error("云端请求标识无效。");
    const now = Date.now();
    if (now >= nextCleanup) {
      prune.run(now - retention);
      nextCleanup = now + 60 * 60 * 1000;
    }
    // Store neither the prompt nor credentials. Only small write acknowledgements are replayed.
    const digest = createHash("sha256").update(JSON.stringify([path, args])).digest("hex");
    if (!claim.run(requestId, digest, now).changes) {
      const row = lookup.get(requestId)!;
      if (row.digest !== digest) throw new RequestConflict("同一请求标识不能用于不同的操作或参数。");
      const running = pending.get(requestId);
      if (running) return running;
      if (row.reply === null) {
        // The process exited before recording a result. It may already have performed the action.
        throw new RequestConflict("上次操作的结果尚未确认。请先检查云端状态，系统不会重复执行。");
      }
      if (row.reply === "failed") throw new RequestConflict("上次操作未成功，请确认当前状态后重新提交。");
      return JSON.parse(String(row.reply)).result;
    }

    const result = Promise.resolve().then(operation).then((value) => {
      finish.run(JSON.stringify({ result: value }), requestId);
      return value;
    }, (error) => {
      // Error text may contain provider details, so never persist it.
      finish.run("failed", requestId);
      throw error;
    }).finally(() => pending.delete(requestId));
    pending.set(requestId, result);
    return result;
  };
}
