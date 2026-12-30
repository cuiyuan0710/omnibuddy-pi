import type { FileChangeDiff, FileChangeSummary, RunChanges } from "@omnibuddy/contracts";
import { fingerprint, makeDiff, maxFileBytes, readImage, summary, workspacePath, type SavedFile } from "./patch.ts";

export interface TurnDetail {
  files: SavedFile[];
  // Single writes refer directly to their net patch. Only successive edits need extra hunks.
  calls: { id: string; diff: FileChangeDiff }[];
}

export interface TurnSummary {
  changes: RunChanges;
  tools: { id: string; change: FileChangeSummary }[];
}

type Write = { id: string; path: string; before: string | null; after: string; diff?: FileChangeDiff };
const maxCaptureBytes = 24 * 1024 * 1024;

export function createCapture(cwd: string) {
  const writes = new Map<string, Write>();
  const paths = new Set<string>();
  let bytes = 0;
  let incomplete = false;

  /** Called inside the tool's file mutation queue. Only commit a successful write. */
  async function prepare(id: string, absolute: string, after: string) {
    const path = workspacePath(cwd, absolute);
    if (!path) return;
    try {
      if ((!paths.has(path) && paths.size >= 200) || after.includes("\0") || Buffer.byteLength(after) > maxFileBytes || bytes >= maxCaptureBytes) {
        incomplete = true;
        return;
      }
      const { text: before } = await readImage(cwd, path);
      if (before === after) return;
      const size = Buffer.byteLength(before ?? "") + Buffer.byteLength(after);
      if (bytes + size > maxCaptureBytes) {
        incomplete = true;
        return;
      }
      bytes += size;
      paths.add(path);
      return () => writes.set(id, { id, path, before, after });
    } catch {
      incomplete = true;
    }
  }

  function tool(id: string, native?: string) {
    const write = writes.get(id);
    if (!write) return;
    try {
      write.diff ??= makeDiff(write.path, write.before, write.after, native);
      return write.diff;
    } catch {
      incomplete = true;
      writes.delete(id);
    }
  }

  function seal() {
    // A shell command or a human may have edited the file between two known writes.
    // Keep disconnected segments separate and never reverse them as one patch.
    const latest = new Map<string, Write[]>();
    const segments: Write[][] = [];
    let disconnected = false;
    for (const write of writes.values()) {
      if (!tool(write.id)) continue;
      const key = process.platform === "win32" ? write.path.toLowerCase() : write.path;
      const previous = latest.get(key);
      if (previous && previous.at(-1)!.after === write.before) previous.push(write);
      else {
        if (previous) disconnected = true;
        const segment = [write];
        latest.set(key, segment);
        segments.push(segment);
      }
    }

    const detail: TurnDetail = { files: [], calls: [] };
    const tools: TurnSummary["tools"] = [];
    for (const segment of segments) {
      const first = segment[0];
      const last = segment.at(-1)!;
      if (first.before === last.after) continue;
      const single = first === last;
      let diff: FileChangeDiff;
      try {
        diff = single ? first.diff! : makeDiff(first.path, first.before, last.after);
      } catch {
        incomplete = true;
        continue;
      }
      detail.files.push({
        diff, before: fingerprint(first.before), after: fingerprint(last.after)!,
        toolId: single ? first.id : undefined,
      });
      for (const call of segment) {
        tools.push({ id: call.id, change: summary(call.diff!) });
        if (!single) detail.calls.push({ id: call.id, diff: call.diff! });
      }
    }
    const changes: RunChanges = {
      files: detail.files.map((file) => summary(file.diff)),
      state: disconnected || incomplete ? "review-only" : "applied",
      ...(disconnected && { discontinuous: true }),
    };
    return { detail, record: { changes, tools }, incomplete };
  }

  return { prepare, tool, seal };
}
