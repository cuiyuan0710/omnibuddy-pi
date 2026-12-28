import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { watch, type FSWatcher, type Stats } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative } from "node:path";
import type {
  WorkspaceFileChange, WorkspaceFileEntry, WorkspaceFilePreview, WorkspaceFileSearch, WorkspaceFileRange,
  WorkspaceGitEntry, WorkspaceSearchOptions,
} from "@omnibuddy/contracts";

const TEXT_LIMIT = 512 * 1024;
const IMAGE_LIMIT = 4 * 1024 * 1024;
const DOCUMENT_INLINE_LIMIT = 2 * 1024 * 1024;
const PDF_CHUNK_SIZE = 256 * 1024;
const OFFICE_CHUNK_SIZE = 1024 * 1024;
const OFFICE_LIMIT = 25 * 1024 * 1024;
const POWERPOINT_LIMIT = 64 * 1024 * 1024;
const SEARCH_LIMIT = 200;
const COMPLETION_LIMIT = 20;
const ignoredDirectories = new Set([".git", ".hg", ".svn", "node_modules", ".venv", "__pycache__"]);
const imageTypes = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".gif", "image/gif"], [".webp", "image/webp"], [".bmp", "image/bmp"],
  [".avif", "image/avif"], [".ico", "image/x-icon"], [".apng", "image/apng"],
]);
const unsupportedDocument = /^\.(?:docm|dot[xm]?|xlsb|xlt[xm]?|pptm?|pps[xm]?|pot[xm]?|odt|ods|odp|rtf|wps|et|dps)$/;
const mediaTypes = new Map([
  [".mp3", "audio/mpeg"], [".wav", "audio/wav"], [".flac", "audio/flac"], [".m4a", "audio/mp4"],
  [".aac", "audio/aac"], [".ogg", "audio/ogg"], [".oga", "audio/ogg"], [".opus", "audio/ogg"], [".weba", "audio/webm"],
  [".mp4", "video/mp4"], [".mov", "video/quicktime"], [".m4v", "video/mp4"], [".webm", "video/webm"],
  [".ogv", "video/ogg"], [".mkv", "video/x-matroska"], [".avi", "video/x-msvideo"],
]);
const unsupportedArchive = /^\.(?:zip|rar|7z|tar|gz|bz2|xz)$/;
const names = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function officeFormat(ext: string) {
  switch (ext) {
    case ".docx": return "docx";
    case ".doc": return "doc";
    case ".pptx": return "pptx";
    case ".xlsx": return "xlsx";
    case ".xlsm": return "xlsm";
    case ".xls": return "xls";
  }
}

function checkOfficeSize(format: Extract<WorkspaceFilePreview, { kind: "office" }>["format"], size: number) {
  const limit = format === "pptx" ? POWERPOINT_LIMIT : OFFICE_LIMIT;
  if (size > limit) throw new Error("文档超过 " + limit / 1024 / 1024 + " MiB，暂不支持预览");
}

function validName(name: string) {
  return name !== "" && name !== "." && name !== ".." && !/[\\/\0:]/.test(name);
}

function missing(reason: unknown) {
  const code = (reason as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

// Registered projects are already canonical. Don't follow a replaced root, junction
// or symlink, including when a directory changes between listing it and opening it.
async function resolvePath(root: string, path: string) {
  if (typeof path !== "string" || (path && !path.split("/").every(validName))) {
    throw new Error("文件路径无效");
  }
  const candidate = join(root, path);
  const actual = await realpath(candidate);
  if (relative(candidate, actual) !== "") throw new Error("暂不支持打开链接路径");
  return actual;
}

async function listEntries(root: string, path: string, sorted = true): Promise<WorkspaceFileEntry[]> {
  const entries = await readdir(await resolvePath(root, path), { withFileTypes: true });
  const visible = entries
    .filter((entry) => validName(entry.name) && (entry.isDirectory() || entry.isFile()))
    .map<WorkspaceFileEntry>((entry) => ({
      name: entry.name,
      path: path ? path + "/" + entry.name : entry.name,
      kind: entry.isDirectory() ? "directory" : "file",
    }));
  if (sorted) visible.sort((a, b) => a.kind === b.kind ? names.compare(a.name, b.name) : a.kind === "directory" ? -1 : 1);
  return visible;
}

// Watch the directory, not the file inode. Editors often replace a file by
// renaming a temporary file over it, producing several events for one save.
function watchDirectory(directory: Promise<string>, onChange: (change: WorkspaceFileChange) => void) {
  let closed = false;
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const names = new Set<string>();
  let unknown = false;
  let listingChanged = false;

  function close() {
    closed = true;
    clearTimeout(timer);
    watcher?.close();
  }
  function fail(reason: unknown) {
    if (closed) return;
    close();
    if (missing(reason)) return; // The parent watch handles removal.
    onChange({ kind: "unavailable" });
  }
  void directory.then((path) => {
    if (closed) return;
    watcher = watch(path, { persistent: false }, (event, name) => {
      if (closed) return;
      if (name && validName(name)) names.add(name);
      else unknown = true;
      if (event === "rename" || unknown) listingChanged = true;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        onChange({ kind: "changed", names: unknown ? [] : [...names], listingChanged });
        names.clear();
        listingChanged = unknown = false;
      }, 120);
    });
    watcher.on("error", fail);
  }).catch(fail);
  return close;
}

function fileVersion(info: Stats) {
  return [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
}

async function readBytes(file: string, count: number, offset = 0, version?: string) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(count);
    let length = 0;
    while (length < count) {
      const { bytesRead } = await handle.read(buffer, length, count - length, offset + length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    // Check the descriptor we actually read so a save cannot mix two revisions.
    if (version !== undefined && (length !== count || fileVersion(await handle.stat()) !== version)) {
      throw new Error("文件已变化，请刷新后重试");
    }
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

async function readFilePreview(file: string): Promise<WorkspaceFilePreview | null> {
  const info = await stat(file);
  if (!info.isFile()) return null;
  const { size } = info;
  if (size === 0) return { kind: "empty", size };
  const ext = extname(file).toLowerCase();
  if (unsupportedDocument.test(ext) || unsupportedArchive.test(ext)) return { kind: "unsupported", size };
  const media = mediaTypes.get(ext);
  if (media) return { kind: media.startsWith("audio/") ? "audio" : "video", mime: media, size, version: fileVersion(info) };
  const office = officeFormat(ext);
  if (ext === ".pdf" || office) {
    if (office) checkOfficeSize(office, size);
    const version = fileVersion(info);
    const chunk = office ? OFFICE_CHUNK_SIZE : PDF_CHUNK_SIZE;
    const bytes = await readBytes(file, size <= DOCUMENT_INLINE_LIMIT ? size : chunk, 0, version);
    if (office) {
      const ole = bytes.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"));
      const zip = bytes.subarray(0, 4).equals(Buffer.from("504b0304", "hex"));
      const legacy = office === "doc" || office === "xls";
      if (ole && !legacy) throw new Error("暂不支持加密文档或扩展名与内容不符的文件");
      if (legacy ? !ole : !zip) throw new Error("文档损坏或格式与扩展名不符");
      return { kind: "office", format: office, size, version, data: bytes.toString("base64") };
    }
    if (!bytes.subarray(0, 1024).includes("%PDF-")) throw new Error("PDF 文件损坏或格式无效");
    return { kind: "pdf", size, version, data: bytes.toString("base64") };
  }

  const mime = imageTypes.get(ext);
  const truncated = size > TEXT_LIMIT;
  if (mime ? size > IMAGE_LIMIT : ext === ".svg" && truncated) return { kind: "too-large", size };

  const bytes = await readBytes(file, mime ? size : Math.min(size, TEXT_LIMIT));
  if (!bytes.length) return { kind: "empty", size: 0 };
  if (mime) return { kind: "image", size, dataUrl: "data:" + mime + ";base64," + bytes.toString("base64") };
  if (bytes.includes(0)) return { kind: "unsupported", size };
  let text: string;
  try {
    // At the byte limit, leave an incomplete final character in the decoder.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return { kind: "unsupported", size };
  }
  if (truncated) {
    const lastBreak = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
    if (lastBreak < 0) return { kind: "too-large", size };
    text = text.slice(0, lastBreak + 1);
  }
  if (!text) return { kind: "empty", size };
  const format = ext === ".svg" ? "svg"
    : ext === ".md" || ext === ".markdown" ? "markdown"
    : ext === ".mmd" || ext === ".mermaid" ? "mermaid" : "text";
  return { kind: "text", format, text, size, truncated };
}

// All paths in porcelain v1 are relative to the repository, including when a
// registered workspace is a subdirectory. Never include siblings in the response.
const runGit = promisify(execFile);
async function gitChanges(root: string): Promise<WorkspaceGitEntry[] | null> {
  await resolvePath(root, "");
  const git = async (...args: string[]) => (await runGit("git", [
    "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", ...args,
  ], { cwd: root, windowsHide: true, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
  let prefix: string;
  let output: string;
  try {
    prefix = (await git("rev-parse", "--show-prefix")).replace(/\r?\n$/, "");
    output = await git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching",
      "--ignore-submodules=all", "--find-renames", "--", ".");
  } catch {
    // A missing Git installation or a non-repository shouldn't block browsing.
    return null;
  }
  const result = new Map<string, WorkspaceGitEntry>();
  const fields = output.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const item = fields[i];
    const code = item.slice(0, 2);
    const name = item.slice(3).replace(/\/$/, "");
    if (/[RC]/.test(code)) i++; // -z puts the destination before the source.
    if (!name.startsWith(prefix)) continue;
    const path = name.slice(prefix.length);
    if (!path.split("/").every(validName)) continue;
    const status = code === "!!" ? "I" : code === "??" ? "U"
      : code.includes("U") || code === "AA" || code === "DD" ? "C"
      : code.includes("D") ? "D" : code.includes("R") ? "R" : /[AC]/.test(code) ? "A" : "M";
    // A staged deletion followed by a newly created file is still readable.
    result.set(path, { path, status });
  }
  return [...result.values()];
}

// Readers are short lived (one per IPC/RPC). Share in-flight builds, not file
// contents, across requests to the same canonical root inside this host only.
interface WorkspaceIndex {
  git?: Promise<WorkspaceGitEntry[] | null>;
  ignored?: string;
  entries?: Promise<WorkspaceFileEntry[]>;
  expiry: ReturnType<typeof setTimeout>;
}
const indexes = new Map<string, WorkspaceIndex>();
function indexFor(root: string) {
  let index = indexes.get(root);
  if (!index) {
    if (indexes.size >= 8) {
      const oldest = indexes.keys().next().value!;
      clearTimeout(indexes.get(oldest)!.expiry);
      indexes.delete(oldest);
    }
    index = { expiry: setTimeout(() => indexes.delete(root), 60_000).unref() };
  }
  indexes.delete(root);
  indexes.set(root, index);
  return index;
}

function refreshGit(root: string, index: WorkspaceIndex) {
  const pending = gitChanges(root).then((changes) => {
    if (index.git === pending) {
      const ignored = changes?.filter(({ status }) => status === "I").map(({ path }) => path).join("\0");
      if (index.ignored !== ignored) index.entries = undefined;
      index.ignored = ignored;
    }
    return changes;
  });
  index.git = pending;
  return pending;
}

function pathKey(path: string) {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function ignoredPaths(changes: WorkspaceGitEntry[] | null) {
  return new Set(changes?.filter((item) => item.status === "I").map((item) => pathKey(item.path)));
}

function searchable({ name, path, kind }: WorkspaceFileEntry, ignored: Set<string>) {
  return !ignored.has(pathKey(path)) && !(kind === "directory" && ignoredDirectories.has(pathKey(name)));
}

// Opening @ or completing a directory shouldn't require walking the entire workspace.
async function directoryCompletions(root: string, path: string, changes: WorkspaceGitEntry[] | null): Promise<WorkspaceFileSearch> {
  const ignored = ignoredPaths(changes);
  let parent = "";
  for (const name of path ? path.split("/") : []) {
    parent = parent ? parent + "/" + name : name;
    if (!validName(name) || !searchable({ name, path: parent, kind: "directory" }, ignored)) {
      return { files: [], hasMore: false };
    }
  }
  try {
    const entries = (await listEntries(root, path)).filter((entry) => searchable(entry, ignored));
    return { files: entries, hasMore: false };
  } catch (reason) {
    if (path && missing(reason)) return { files: [], hasMore: false };
    throw reason;
  }
}

async function buildIndex(root: string, changes: WorkspaceGitEntry[] | null) {
  const ignored = ignoredPaths(changes);
  const entries: WorkspaceFileEntry[] = [];
  const dirs = [""];
  for (let i = 0; i < dirs.length;) {
    const batch = dirs.slice(i, i + 12);
    i += batch.length;
    const lists = await Promise.all(batch.map((dir) => listEntries(root, dir, false).catch((reason) => {
      if (!dir) throw reason;
      return [];
    })));
    for (const list of lists) {
      for (const entry of list) {
        if (!searchable(entry, ignored)) continue;
        if (entry.kind === "directory") dirs.push(entry.path);
        entries.push(entry);
      }
    }
  }
  return entries;
}

function changedEntries(changes: WorkspaceGitEntry[]) {
  const entries = new Map<string, WorkspaceFileEntry>();
  for (const change of changes) {
    if (change.status === "I") continue;
    let path = change.path;
    while (path && !entries.has(path)) {
      const slash = path.lastIndexOf("/");
      entries.set(path, { name: path.slice(slash + 1), path, kind: path === change.path ? "file" : "directory" });
      if (slash < 0) break;
      path = path.slice(0, slash);
    }
  }
  return [...entries.values()];
}

// Prefer exact basenames, then prefixes, substrings, and finally close
// subsequences. A filename match outranks the same match in a parent folder.
function scorePart(value: string, term: string) {
  if (value === term) return 1000;
  const index = value.indexOf(term);
  if (index === 0) return 850;
  if (index > 0) return 700 - Math.min(80, index);
  let offset = 0;
  let gaps = 0;
  let boundaries = 0;
  for (const char of term) {
    const next = value.indexOf(char, offset);
    if (next === -1) return 0;
    if (!next || "/._- ".includes(value[next - 1])) boundaries++;
    if (offset) gaps += next - offset;
    offset = next + char.length;
  }
  return 400 + Math.min(80, boundaries * 15) - Math.min(300, gaps * 4);
}

// Pi TUI's scoreEntry uses the entire query, including spaces in quoted names.
function completionScore(name: string, path: string, query: string) {
  if (name === query) return 100;
  if (name.startsWith(query)) return 80;
  if (name.includes(query)) return 50;
  return path.includes(query) ? 30 : 0;
}

function rankEntries(entries: WorkspaceFileEntry[], query: string, completion = false): WorkspaceFileSearch {
  // Pi scopes @dir/term to that subtree when dir exists, otherwise it matches the full path.
  let prefix = "";
  if (completion && query.includes("/")) {
    const directory = query.slice(0, query.lastIndexOf("/"));
    if (entries.some((entry) => entry.kind === "directory" && entry.path.toLowerCase() === directory)) {
      prefix = directory + "/";
      query = query.slice(prefix.length);
    }
  }
  const terms = completion ? [] : query.split(/\s+/);
  const matches: { entry: WorkspaceFileEntry; score: number; depth: number }[] = [];
  for (const entry of entries) {
    const path = entry.path.toLowerCase();
    if (prefix && !path.startsWith(prefix)) continue;
    const name = entry.name.toLowerCase();
    let score = completion ? completionScore(name, path.slice(prefix.length), query) : 0;
    for (const term of terms) {
      const base = scorePart(name, term);
      const part = base ? base + 400 : scorePart(path, term);
      if (!part) { score = 0; break; }
      score += part;
    }
    if (score) {
      if (completion && entry.kind === "directory") score += 10;
      matches.push({ entry, score, depth: completion ? path.split("/").length : 0 });
    }
  }
  matches.sort((a, b) => b.score - a.score
    || a.depth - b.depth
    || a.entry.path.length - b.entry.path.length || names.compare(a.entry.path, b.entry.path));
  const limit = completion ? COMPLETION_LIMIT : SEARCH_LIMIT;
  return { files: matches.slice(0, limit).map(({ entry }) => entry), hasMore: matches.length > limit };
}

async function readRange(root: string, path: string, range: WorkspaceFileRange, media: boolean) {
  const file = await resolvePath(root, path);
  const ext = extname(file).toLowerCase();
  const format = !media && officeFormat(ext);
  const limit = media ? 1024 * 1024 : format ? OFFICE_CHUNK_SIZE : PDF_CHUNK_SIZE;
  if ((media ? !mediaTypes.has(ext) : ext !== ".pdf" && !format) || typeof range?.version !== "string"
    || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end)
    || range.start < 0 || range.end <= range.start || range.end - range.start > limit) {
    throw new Error("文件读取范围无效");
  }
  const info = await stat(file);
  if (!info.isFile() || fileVersion(info) !== range.version) throw new Error("文件已变化，请刷新后重试");
  if (format) checkOfficeSize(format, info.size);
  if (range.end > info.size) throw new Error("文件读取范围无效");
  return (await readBytes(file, range.end - range.start, range.start, range.version)).toString("base64");
}

// The host resolves the project/session to a trusted root. The SSH runtime
// ships this module standalone, so only Node built-ins are imported at runtime.
export function workspaceFiles(root: string) {
  if (!isAbsolute(root)) throw new Error("工作目录无效");
  return {
    watchDirectory(path: string, onChange: (change: WorkspaceFileChange) => void) {
      return watchDirectory(resolvePath(root, path), (change) => {
        const index = indexes.get(root);
        if (index && change.kind === "changed") {
          index.git = undefined;
          if (change.listingChanged || change.names.includes(".gitignore")) index.entries = undefined;
        }
        onChange(change);
      });
    },
    async listDirectory(path: string) {
      try {
        return await listEntries(root, path);
      } catch (reason) {
        if (path && missing(reason)) return null;
        throw reason;
      }
    },
    async readPreview(path: string) {
      try {
        return await readFilePreview(await resolvePath(root, path));
      } catch (reason) {
        if (missing(reason)) return null;
        throw reason;
      }
    },
    localPath(path: string) { return resolvePath(root, path); },
    readDocumentRange(path: string, range: WorkspaceFileRange) { return readRange(root, path, range, false); },
    readMediaRange(path: string, range: WorkspaceFileRange) { return readRange(root, path, range, true); },
    gitStatus() {
      return refreshGit(root, indexFor(root));
    },
    async searchFiles(query: string, options?: WorkspaceSearchOptions, signal?: AbortSignal): Promise<WorkspaceFileSearch> {
      if (typeof query !== "string") throw new Error("搜索内容无效");
      const completion = options?.pathCompletion;
      const relative = (completion ? query : query.trim()).replaceAll("\\", "/");
      let needle = relative.toLowerCase();
      if (!completion) {
        const prefix = root.replaceAll("\\", "/").toLowerCase().replace(/\/+$/, "") + "/";
        if (needle.startsWith(prefix)) needle = needle.slice(prefix.length);
        needle = needle.replace(/\/+$/, "");
      }
      needle = needle.replace(/^\.\//, "");
      if ((!needle && !completion) || signal?.aborted) return { files: [], hasMore: false };
      await resolvePath(root, "");
      const index = indexFor(root);
      if (options?.refresh) {
        index.entries = undefined;
        index.git = undefined;
      }
      const changes = await (index.git ?? refreshGit(root, index));
      if (signal?.aborted) return { files: [], hasMore: false };
      if (completion && (!needle || needle.endsWith("/"))) {
        return directoryCompletions(root, relative.replace(/^\.\//, "").slice(0, -1), changes);
      }
      if (options?.changedOnly) return rankEntries(changedEntries(changes ?? []), needle);
      const pending = index.entries ??= buildIndex(root, changes);
      try {
        const entries = await pending;
        return signal?.aborted ? { files: [], hasMore: false } : rankEntries(entries, needle, completion);
      } catch (reason) {
        if (index.entries === pending) index.entries = undefined;
        throw reason;
      }
    },
  };
}
