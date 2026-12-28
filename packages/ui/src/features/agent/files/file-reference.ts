export type FileLineRange = { start: number; end: number };
export type FileReference = { path: string; lines?: FileLineRange[]; heading?: string };

export function formatFilePath(path: string, cwd?: string) {
  if (!cwd) return path;
  const slash = cwd.includes("\\") ? "\\" : "/";
  return cwd.replace(/[\\/]+$/, "") + slash + path.replaceAll("/", slash);
}

const location = /(?::\d+(?::\d+|(?:-\d+)?(?:,\d+(?:-\d+)?)*)|#L\d+(?:-L?\d+)?(?:,L?\d+(?:-L?\d+)?)*)$/i;

export function parseFileLines(value: string, total = Number.MAX_SAFE_INTEGER): FileLineRange[] | undefined {
  if (!/^L?\d+(?:-L?\d+)?(?:,L?\d+(?:-L?\d+)?)*$/i.test(value)) return;
  const ranges: FileLineRange[] = [];
  for (const segment of value.replace(/L/gi, "").split(",")) {
    const [start, end = start] = segment.split("-").map(Number);
    if (start < 1 || start > total || end < start || end > total) return;
    ranges.push({ start, end });
  }
  return ranges;
}

export function parseFileReference(value: string, cwd: string, markdownPath?: string): FileReference | undefined {
  if (!value || value.length > 4096) return;
  let path: string;
  try {
    path = decodeURIComponent(value).replaceAll("\\", "/");
  } catch {
    return;
  }
  const suffix = location.exec(path);
  if (suffix) path = path.slice(0, suffix.index);
  let heading: string | undefined;
  if (markdownPath) {
    const hash = path.indexOf("#");
    if (hash !== -1) {
      heading = path.slice(hash + 1) || undefined;
      path = path.slice(0, hash);
    }
    if (!path && (heading || suffix)) path = "./" + markdownPath.slice(markdownPath.lastIndexOf("/") + 1);
  }
  if (/^file:\/\/\//i.test(path)) path = path.slice("file://".length);
  path = path.replace(/^\/(?=[a-z]:\/)/i, "");
  const windows = /^[a-z]:\//i.test(path);
  const absolute = windows || path.startsWith("/");
  if (absolute) {
    const root = cwd.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
    if (!cwd || !(windows ? path.toLowerCase().startsWith(root.toLowerCase()) : path.startsWith(root))) return;
    path = path.slice(root.length);
  }
  if (/[<>:"|?*#\x00-\x1f]/.test(path) || path.endsWith("/") || path.startsWith("/") || path.startsWith("~/")) return;
  // Parent references are valid inside Markdown only while the target remains in the project.
  const segments = markdownPath && !absolute ? markdownPath.split("/").slice(0, -1) : [];
  for (const part of path.split("/")) {
    if (!part) return;
    if (part === ".") continue;
    if (part === "..") {
      if (!markdownPath || absolute || !segments.length) return;
      segments.pop();
    } else segments.push(part);
  }
  if (!segments.length || /(?:^|\/)\.{1,2}$/.test(path)) return;

  const lines = suffix ? parseFileLines(suffix[0].slice(1).split(":")[0]) : undefined;
  return { path: segments.join("/"), lines, ...(heading && { heading }) };
}
