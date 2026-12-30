import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { parsePatch } from "diff";
import type { GitReview, GitReviewFile, GitReviewRequest } from "@omnibuddy/contracts";
import { makeDiff, readImage, workspacePath } from "./patch.ts";

const exec = promisify(execFile);
const MiB = 1024 * 1024;
const maxPatch = 2 * MiB;
const maxLines = 50_000;
type Git = (args: string[], maxBuffer?: number) => Promise<string>;

function gitFor(cwd: string): Git {
  return async (args, maxBuffer = 16 * MiB) => {
    try {
      const { stdout } = await exec("git", [
        "--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
        ...args,
      ], { cwd, env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
        windowsHide: true, timeout: 15_000, maxBuffer });
      return stdout;
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & { killed?: boolean };
      if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        throw new RangeError("Git 变更列表过大，请缩小审查范围。");
      }
      if (failure.killed) throw new Error("读取 Git 变更超时，请稍后重试。");
      throw error;
    }
  };
}

function validPath(path: string) {
  return typeof path === "string" && !/[\\:\0]/.test(path)
    && path.split("/").every((name) => name && name !== "." && name !== ".." && name.toLowerCase() !== ".git");
}

// With -z Git emits all raw entries first, then numstat. A rename has two
// NUL-terminated paths in each section. Paths may contain tabs or newlines.
function trackedFiles(root: string, output: string) {
  const fields = output.split("\0");
  const files = new Map<string, GitReviewFile>();
  let i = 0;
  while (fields[i]?.startsWith(":")) {
    const code = fields[i++].split(" ").at(-1)![0];
    const oldPath = code === "R" || code === "C" ? fields[i++] : undefined;
    const path = fields[i++];
    if (!validPath(path) || (oldPath && !validPath(oldPath))) continue;
    if (files.get(path)?.kind === "conflict") continue;
    const kind = code === "A" ? "added" : code === "D" ? "deleted" : code === "U" ? "conflict" : oldPath ? "renamed" : "modified";
    const file: GitReviewFile = { path, oldPath, kind, additions: 0, deletions: 0 };
    if (kind === "conflict") {
      file.preview = "unavailable";
      file.countsMissing = true;
    } else if (!workspacePath(root, join(root, path)) || (oldPath && !workspacePath(root, join(root, oldPath)))) {
      file.preview = "protected";
    }
    files.set(path, file);
  }
  while (fields[i]) {
    const stat = /^([0-9]+|-)\t([0-9]+|-)\t([\s\S]*)$/.exec(fields[i++]);
    if (!stat) continue;
    if (!stat[3]) i++; // Skip the source of a rename.
    const file = files.get(stat[3] || fields[i++]);
    if (!file || file.kind === "conflict") continue;
    if (stat[1] === "-") file.preview ??= "binary";
    else {
      file.additions = Number(stat[1]);
      file.deletions = Number(stat[2]);
      if (file.additions + file.deletions > maxLines) file.preview ??= "too-large";
    }
  }
  return [...files.values()];
}

async function tracked(git: Git, root: string, { source, file }: GitReviewRequest) {
  const paths = !file ? ["."] : file.oldPath ? [file.oldPath, file.path] : [file.path];
  const args = ["diff", "--relative", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv",
    "--no-color", "--ignore-submodules=all"];
  if (source === "staged") args.push("--cached");
  let output: string;
  let oversized = false;
  try {
    const patch = file ? ["--patch", "--unified=3"] : [];
    output = await git([...args, ...patch, "--", ...paths], file ? maxPatch : undefined);
  } catch (error) {
    if (!file || !(error instanceof RangeError)) throw error;
    // Keep the real kind and counts even if a single long line overflows the patch buffer.
    output = await git([...args, "--", ...paths]);
    oversized = true;
  }
  const separator = output.indexOf("\0\0");
  const entries = trackedFiles(root, separator < 0 ? output : output.slice(0, separator));
  if (!file) return entries;
  const entry = entries.find((item) => item.path === file.path && item.oldPath === file.oldPath);
  if (!entry) return [];
  if (oversized) entry.preview ??= "too-large";
  if (!entry.preview) {
    const patch = separator < 0 ? "" : output.slice(separator + 2);
    if (entries.length !== 1 || patch.includes("\uFFFD")) entry.preview = "unavailable";
    else {
      try {
        entry.hunks = parsePatch(patch)[0]?.hunks ?? [];
        if (!entry.hunks.length && entry.additions + entry.deletions) entry.preview = "unavailable";
      } catch {
        entry.preview = "unavailable";
      }
    }
  }
  return [entry];
}

async function untracked(git: Git, root: string, path?: string) {
  const output = await git(["ls-files", "--others", "--exclude-standard", "-z", "--", path ?? "."]);
  const files: GitReviewFile[] = [];
  let budget = 16 * MiB;
  for (const name of output.split("\0")) {
    if (!validPath(name) || (path && name !== path)) continue;
    const file: GitReviewFile = { path: name, kind: "untracked", additions: 0, deletions: 0, countsMissing: true };
    files.push(file);
    if (!workspacePath(root, join(root, name))) { file.preview = "protected"; continue; }
    // Bound the cost of a large untracked tree. Individual files still load on demand.
    if (!path && (files.length > 200 || budget <= 0)) continue;
    try {
      // Charge bytes before decoding so binary files also consume the scan budget.
      const { text } = await readImage(root, name, Math.min(maxPatch, budget), (bytes) => { budget -= bytes; });
      if (text === null) { files.pop(); continue; }
      let count = text && !text.endsWith("\n") ? 1 : 0;
      for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
      file.additions = count;
      file.countsMissing = false;
      if (count > maxLines) file.preview = "too-large";
      else if (path) file.hunks = makeDiff(path, null, text).hunks;
    } catch (error) {
      if (error instanceof RangeError && budget < maxPatch) continue;
      file.preview = error instanceof TypeError ? "binary" : error instanceof RangeError ? "too-large" : "unavailable";
    }
  }
  return files;
}

/** Called only after the host has resolved the project or daily workspace. Never writes the index or snapshots. */
export async function readGitReview(root: string, request: GitReviewRequest): Promise<GitReview | null> {
  const { source, file } = request ?? {};
  if ((source !== "unstaged" && source !== "staged") || (file && (!validPath(file.path)
    || (file.oldPath !== undefined && !validPath(file.oldPath)) || (file.untracked && source !== "unstaged")))) {
    throw new Error("审查来源或文件路径无效。");
  }
  const git = gitFor(root);
  try {
    if ((await git(["rev-parse", "--is-inside-work-tree"])).trim() !== "true") return null;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT" || failure.stderr?.includes("not a git repository")) return null;
    throw new Error("无法确定 Git 工作区，请检查目录及权限。");
  }

  if (file?.untracked) return { files: await untracked(git, root, file.path) };
  const files = await tracked(git, root, request);
  if (source === "unstaged" && !file) files.push(...await untracked(git, root));
  return { files };
}
