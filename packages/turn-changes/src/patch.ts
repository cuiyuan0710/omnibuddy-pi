import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { applyPatch, parsePatch, reversePatch, structuredPatch } from "diff";
import type { ChangePreviewFile, FileChangeDiff, FileChangeSummary } from "@omnibuddy/contracts";

export const maxFileBytes = 10 * 1024 * 1024;
export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
export const fingerprint = (text: string | null) => text === null ? null : createHash("sha256").update(text).digest("hex");
export const summary = ({ path, kind, additions, deletions }: FileChangeSummary): FileChangeSummary =>
  ({ path, kind, additions, deletions });

export interface SavedFile {
  diff: FileChangeDiff;
  before: string | null;
  after: string;
  toolId?: string;
}

export function workspacePath(cwd: string, file: string) {
  const name = relative(cwd, file);
  if (!name || isAbsolute(name) || name === ".." || name.startsWith(".." + sep)) return;
  const path = name.split(sep).join("/");
  if (/(^|\/)(\.git|\.ssh|\.aws|\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519)|credentials\.json|[^/]*\.(?:pem|key|p12|pfx))($|\/)/i.test(path)) return;
  return path;
}

// Recheck the actual parent on replay. A directory may have become a link since capture.
export async function readImage(cwd: string, path: string, limit = maxFileBytes, onRead?: (bytes: number) => void) {
  const absolute = resolve(cwd, path);
  if (workspacePath(cwd, absolute) !== path ||
      relative(await realpath(cwd), await realpath(dirname(absolute))) !== relative(cwd, dirname(absolute))) {
    throw new Error("文件已移出工作区或路径已改变。");
  }
  const info = await lstat(absolute).catch((error) => {
    if (!missing(error)) throw error;
  });
  if (!info) return { absolute, text: null, mode: undefined };
  if (!info.isFile() || info.nlink !== 1) throw new Error("无法审查此文件。");
  if (info.size > limit) throw new RangeError("文件过大。");
  const bytes = await readFile(absolute);
  onRead?.(bytes.length);
  if (bytes.includes(0)) throw new TypeError("无法审查二进制文件。");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return { absolute, text, mode: info.mode };
}

const exact = { autoConvertLineEndings: false };

export function makeDiff(path: string, before: string | null, after: string, native?: string): FileChangeDiff {
  // Pi normalizes BOM and line endings. Use its patch only if it reproduces the actual bytes.
  let hunks: FileChangeDiff["hunks"] | undefined;
  if (native && before !== null) {
    try {
      const [patch] = parsePatch(native);
      if (patch && applyPatch(before, patch, exact) === after) hunks = patch.hunks;
    } catch { /* Fall back to the original text. */ }
  }
  hunks ??= structuredPatch(path, path, before ?? "", after, undefined, undefined, { context: 3, timeout: 250 })?.hunks;
  if (!hunks) throw new Error("文件变更过大。");
  let additions = 0, deletions = 0;
  for (const { lines } of hunks) {
    for (const line of lines) {
      if (line.startsWith("+")) additions++;
      if (line.startsWith("-")) deletions++;
    }
  }
  return { path, kind: before === null ? "added" : "modified", additions, deletions, hunks };
}

export async function atomicWrite(file: string, text: string, mode = 0o600) {
  const temp = join(dirname(file), ".omnibuddy-" + randomUUID() + ".tmp");
  try {
    await writeFile(temp, text, { flag: "wx", mode });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

class FileConflict extends Error {
  reason: string;
  constructor(path: string, reason: string) {
    super(path + " " + reason);
    this.reason = reason;
  }
}

class FileContentChanged extends FileConflict {
  constructor(path: string) {
    super(path, "文件内容已被修改。");
  }
}

async function preflight(cwd: string, file: SavedFile, undo: boolean) {
  const { before, after, diff: { path, hunks } } = file;
  const image = await readImage(cwd, path);
  const expected = undo ? after : before;
  const target = undo ? before : after;
  if (expected === null && image.text !== null) throw new FileConflict(path, "同名文件已存在，无法重新创建。");
  if (expected !== null && image.text === null) throw new FileConflict(path, "文件已被移除。");
  if (fingerprint(image.text) !== expected) throw new FileContentChanged(path);
  const patch = { oldFileName: path, newFileName: path, oldHeader: undefined, newHeader: undefined, hunks };
  const next = target === null ? null : applyPatch(image.text ?? "", undo ? reversePatch(patch) : patch, exact);
  if (next === false || fingerprint(next) !== target) throw new FileConflict(path, "补丁无法精确还原。");
  return async (rollback: boolean) => {
    const from = rollback ? next : image.text;
    const to = rollback ? image.text : next;
    if ((await readImage(cwd, path)).text !== from) throw new FileContentChanged(path);
    if (to === null) await unlink(image.absolute);
    else if (from === null) await writeFile(image.absolute, to, { flag: "wx", mode: image.mode });
    else await atomicWrite(image.absolute, to, image.mode);
  };
}

/** Do not retain prepared writes across a confirmation dialog. Apply always checks again. */
export async function previewFiles(cwd: string, files: SavedFile[], undo: boolean) {
  const result: ChangePreviewFile[] = [];
  for (const file of files) {
    const path = file.diff.path;
    const operation = file.before !== null ? "modify" : undo ? "delete" : "create";
    try {
      await preflight(cwd, file, undo);
      result.push({ path, operation });
    } catch (error) {
      const reason = error instanceof FileConflict ? error.reason
        : missing(error) ? "找不到文件所在的目录。"
        : error instanceof RangeError ? "当前文件超过可验证的大小。"
        : "无法读取或验证当前文件。";
      result.push({ path, operation, reason, contentChanged: error instanceof FileContentChanged });
    }
  }
  return result;
}

/** Check every target before touching the first one. Roll back ordinary write/index failures. */
export async function applyFiles(cwd: string, files: SavedFile[], undo: boolean, commit: () => Promise<void>) {
  const operations = [];
  for (const file of files) operations.push(await preflight(cwd, file, undo));
  const done = [];
  try {
    for (const operation of operations) {
      await operation(false);
      done.push(operation);
    }
    await commit();
  } catch (error) {
    let incomplete = false;
    for (const operation of done.reverse()) {
      try { await operation(true); } catch { incomplete = true; }
    }
    if (incomplete) throw new Error("部分文件未能恢复，请检查工作区。");
    throw error;
  }
}
