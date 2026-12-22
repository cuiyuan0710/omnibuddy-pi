import type { WorkspaceFileEntry, WorkspaceGitEntry, WorkspaceGitStatus } from "@omnibuddy/contracts";

export interface TreeRow {
  entry: WorkspaceFileEntry;
  key: string;
  depth: number;
  status?: WorkspaceGitStatus;
  expanded?: boolean;
  missing?: boolean;
  hint?: string;
}

const priority = { C: 5, M: 4, A: 3, D: 3, R: 3, U: 2, I: 1 };
const sort = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

// Deleted files and their missing ancestors have no directory entries. Keep
// these rows separate from the physical tree so they never create watchers.
export function gitTree(changes: WorkspaceGitEntry[], pathKey: (path: string) => string) {
  const marks = new Map<string, WorkspaceGitStatus>();
  const deleted = new Map<string, Map<string, WorkspaceFileEntry>>();
  for (const { path, status } of changes) {
    let current = path;
    while (current) {
      const key = pathKey(current);
      const slash = current.lastIndexOf("/");
      const parent = slash === -1 ? "" : current.slice(0, slash);
      const previous = marks.get(key);
      if (!previous || priority[status] > priority[previous]) marks.set(key, status);
      if (status === "D") {
        const siblings = deleted.get(pathKey(parent)) ?? new Map<string, WorkspaceFileEntry>();
        siblings.set(key, { path: current, name: current.slice(slash + 1), kind: path === current ? "file" : "directory" });
        deleted.set(pathKey(parent), siblings);
      }
      if (status === "I" || (previous === status && path !== current)) break;
      current = parent;
    }
  }
  return { marks, deleted };
}

export type DirectoryData = Map<string, WorkspaceFileEntry[] | null>;
export type GitTree = ReturnType<typeof gitTree>;

export function flattenTree(
  data: DirectoryData, git: GitTree, expanded: Set<string>, pathKey: (path: string) => string, changedOnly: boolean,
) {
  const rows: TreeRow[] = [];
  const load: string[] = [];
  function visit(path: string, depth: number, missing: boolean, ignored: boolean) {
    const parent = pathKey(path);
    if (!missing) load.push(path);
    const entries = missing ? [] : data.get(parent);
    if (!entries) return;
    let children = entries;
    const deleted = git.deleted.get(parent);
    let physical: Set<string> | undefined;
    if (deleted) {
      physical = new Set(entries.map((entry) => pathKey(entry.path)));
      const extras = [...deleted].filter(([key]) => !physical!.has(key)).map(([, entry]) => entry);
      children = entries.concat(extras).sort((a, b) => a.kind === b.kind
        ? sort.compare(a.name, b.name) : a.kind === "directory" ? -1 : 1);
    }
    for (const entry of children) {
      const key = pathKey(entry.path);
      const status = ignored ? "I" : git.marks.get(key);
      if (changedOnly && (!status || status === "I")) continue;
      const absent = !!physical && !physical.has(key);
      const open = entry.kind === "directory" ? expanded.has(key) : undefined;
      const row: TreeRow = { entry, key, depth, status, expanded: open, missing: absent };
      rows.push(row);
      if (open) {
        const start = rows.length;
        visit(entry.path, depth + 1, absent, status === "I");
        if (start === rows.length && !absent && data.get(key) !== null) {
          row.hint = !data.has(key) ? "正在读取…" : changedOnly ? "无变更" : "空目录";
        }
      }
    }
  }
  visit("", 0, false, false);
  return { rows, load };
}
