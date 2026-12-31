import { lstat, mkdir, readFile, readdir, rm, unlink } from "node:fs/promises";
import { join, relative } from "node:path";
import type { ChangeAction } from "@omnibuddy/contracts";
import { applyFiles, atomicWrite, missing, previewFiles } from "./patch.ts";
import type { TurnDetail, TurnSummary } from "./capture.ts";

const MiB = 1024 * 1024;
export const limits = { detailBytes: 16 * MiB, sessionBytes: 32 * MiB, sessionCount: 100, totalBytes: 1024 * MiB, totalCount: 3200 };
const validId = (id: string) => typeof id === "string" && /^[a-z0-9_-]{1,128}$/i.test(id);
type Size = { sessionId: string; runId: string; bytes: number; at: number };
interface Index {
  cwd: string;
  sessionFile?: string;
  entries: (TurnSummary & Omit<Size, "sessionId">)[];
}

export function openStore(agentDir: string, budget = limits) {
  const root = join(agentDir, "turn-change-sets");
  const directory = (id: string) => {
    if (!validId(id)) throw new Error("会话标识无效。");
    return join(root, id);
  };
  const detailPath = (id: string, runId: string) => {
    if (!validId(runId) || runId.toLowerCase() === "index") throw new Error("任务标识无效。");
    return join(directory(id), runId + ".json");
  };
  const indexPath = (id: string) => join(directory(id), "index.json");
  const saveIndex = (id: string, index: Index) => atomicWrite(indexPath(id), JSON.stringify(index));
  const sizes = new Map<string, Size[]>();
  let queue = Promise.resolve();

  function serialize<T>(operation: () => Promise<T>) {
    const result = queue.then(operation);
    queue = result.then(() => {}, () => {});
    return result;
  }

  async function load(id: string, cwd?: string): Promise<Index | undefined> {
    try {
      if (!(await lstat(root)).isDirectory() || !(await lstat(directory(id))).isDirectory()) throw new Error("无效的变更目录。");
      const index: Index = JSON.parse(await readFile(indexPath(id), "utf8"));
      if (cwd && relative(cwd, index.cwd) !== "") throw new Error("变更记录与工作目录不匹配。");
      return index;
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }

  function remember(id: string, index: Index) {
    sizes.set(id, index.entries.map(({ runId, bytes, at }) => ({ sessionId: id, runId, bytes, at })));
  }

  async function erase(id: string) {
    await rm(directory(id), { recursive: true, force: true });
    sizes.delete(id);
  }

  // Load small indexes once, outside the chat/history path. Never scan detail bodies to enforce quotas.
  async function initialize() {
    const info = await lstat(root).catch((error) => { if (!missing(error)) throw error; });
    if (!info?.isDirectory()) return;
    const dirs = await readdir(root, { withFileTypes: true }).catch((error) => {
      if (!missing(error)) throw error;
      return [];
    });
    for (const dir of dirs) {
      if (!dir.isDirectory() || !validId(dir.name)) continue;
      try {
        const index = await load(dir.name);
        const retained = new Set(index?.entries.map((entry) => entry.runId + ".json"));
        if (index?.sessionFile && /^sessions\/[a-f0-9]{64}\/[^/\\]+\.jsonl$/i.test(index.sessionFile)) {
          // A crash between deleting a transcript and its side directory can leave an orphan.
          const exists = await lstat(join(agentDir, index.sessionFile)).catch((error) => {
            if (!missing(error)) throw error;
          });
          if (!exists) { await erase(dir.name); continue; }
        }
        if (index) remember(dir.name, index);
        for (const name of await readdir(directory(dir.name))) {
          if (!retained.has(name) && (/^[\da-f-]{36}\.json$/i.test(name) || /^\.omnibuddy-[\da-f-]{36}\.tmp$/i.test(name))) {
            await unlink(join(directory(dir.name), name));
          }
        }
      } catch (error) { console.warn("无法检查变更索引", error); }
    }
  }

  async function prune(id: string, index: Index) {
    let bytes = 0;
    // Keep a continuous suffix even when an older, smaller patch could fit in a gap.
    const kept = index.entries.slice(-budget.sessionCount).reverse().filter((item) => {
      bytes += item.bytes;
      return bytes <= budget.sessionBytes;
    }).reverse();
    const entries = [...sizes.values()].flat().filter((entry) => entry.sessionId !== id);
    for (const { runId, bytes, at } of kept) entries.push({ sessionId: id, runId, bytes, at });
    entries.reverse().sort((a, b) => b.at - a.at);
    const evictions = new Map<string, Set<string>>();
    let total = 0;
    for (const [i, item] of entries.entries()) {
      total += item.bytes;
      if (i < budget.totalCount && total <= budget.totalBytes) continue;
      if (!evictions.has(item.sessionId)) evictions.set(item.sessionId, new Set());
      evictions.get(item.sessionId)!.add(item.runId);
    }
    const retained = new Set(kept.map((item) => item.runId));
    const dropped = evictions.get(id) ?? new Set<string>();
    for (const item of index.entries) if (!retained.has(item.runId)) dropped.add(item.runId);
    evictions.set(id, dropped);

    for (const [sessionId, removed] of evictions) {
      const target = sessionId === id ? index : await load(sessionId);
      if (!target) { sizes.delete(sessionId); continue; }
      target.entries = target.entries.filter((entry) => !removed.has(entry.runId));
      if (!target.entries.length) { await erase(sessionId); continue; }
      await saveIndex(sessionId, target);
      remember(sessionId, target);
      for (const runId of removed) {
        await unlink(detailPath(sessionId, runId)).catch((error) => { if (!missing(error)) throw error; });
      }
    }
  }

  async function read(id: string, cwd: string, runId: string) {
    const index = await load(id, cwd);
    const entry = index?.entries.find((item) => item.runId === runId);
    if (!index || !entry) throw new Error("这轮变更记录已清理或不存在。");
    const detail: TurnDetail = JSON.parse(await readFile(detailPath(id, runId), "utf8"));
    return { index, entry, detail };
  }

  async function readAction(id: string, cwd: string, runId: string, action: ChangeAction) {
    const record = await read(id, cwd, runId);
    const undo = action === "undo";
    if ((!undo && action !== "redo") || record.entry.changes.state !== (undo ? "applied" : "undone")) {
      throw new Error("当前记录无法执行该操作，请重新打开会话。");
    }
    // Never apply a partial set if a detail file no longer matches the saved index.
    const files = record.entry.changes.files;
    const patches = record.detail.files;
    if (!files.length || files.length !== patches.length || files.some(({ path, kind }, i) =>
      patches[i].diff.path !== path || (patches[i].before === null) !== (kind === "added"))) {
      throw new Error("本轮文件变更记录不完整，无法安全恢复。");
    }
    return { ...record, undo };
  }

  void serialize(initialize).catch((error) => console.warn("无法读取变更目录", error));
  return {
    load,
    read,
    save(id: string, cwd: string, runId: string, sessionFile: string | undefined, record: TurnSummary, detail: TurnDetail) {
      return serialize(async () => {
        const text = JSON.stringify(detail);
        const bytes = Buffer.byteLength(text);
        if (bytes > budget.detailBytes) throw new Error("本轮变更过大，未保存审查记录。");
        const index = await load(id, cwd) ?? { cwd, entries: [] };
        if (sessionFile) index.sessionFile = relative(agentDir, sessionFile).replaceAll("\\", "/");
        const path = detailPath(id, runId);
        await mkdir(directory(id), { recursive: true, mode: 0o700 });
        await atomicWrite(path, text);
        index.entries.push({ runId, at: Date.now(), bytes, ...record });
        await prune(id, index);
      });
    },
    preview(id: string, cwd: string, runId: string, action: ChangeAction) {
      return serialize(async () => {
        const { detail, undo } = await readAction(id, cwd, runId, action);
        return previewFiles(cwd, detail.files, undo);
      });
    },
    apply(id: string, cwd: string, runId: string, action: ChangeAction) {
      return serialize(async () => {
        const { index, entry, detail, undo } = await readAction(id, cwd, runId, action);
        await applyFiles(cwd, detail.files, undo, async () => {
          entry.changes.state = undo ? "undone" : "applied";
          await saveIndex(id, index);
        });
        return entry.changes.state;
      });
    },
    remove(id: string, cwd: string) {
      return serialize(async () => {
        if (await load(id, cwd)) await erase(id);
      });
    },
  };
}
