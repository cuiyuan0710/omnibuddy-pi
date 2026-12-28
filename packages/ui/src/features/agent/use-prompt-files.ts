import { useEffect, useMemo, useState } from "react";
import type { UiRuntime, WorkspaceFileScope } from "@omnibuddy/contracts";
import { toast } from "sonner";
import { userFacingError } from "@/lib/user-facing-error";
import { flattenTree, gitTree, type DirectoryData } from "./files/file-tree-model";

const pathKey = (path: string) => path;
const noChanges = gitTree([], pathKey);

interface PromptTree {
  scope: WorkspaceFileScope;
  query: string;
  data: DirectoryData;
  expanded: Set<string>;
  hasMore: boolean;
  load: (directory: string) => void;
}

function visibleRows({ data, expanded, query }: PromptTree) {
  const { rows } = flattenTree(data, noChanges, expanded, pathKey, false);
  if (!query || query.endsWith("/") || !expanded.size) return rows;

  // A ranked hit can also appear under a matching folder. Keep its deepest visible occurrence.
  const depths = new Map<string, number>();
  for (const { key, depth } of rows) depths.set(key, Math.max(depths.get(key) ?? 0, depth));
  return rows.filter((row) => row.depth === depths.get(row.key));
}

export function usePromptFiles(files: UiRuntime["files"], scope?: WorkspaceFileScope, query?: string) {
  const [result, setResult] = useState<PromptTree | null>();
  useEffect(() => {
    setResult(undefined);
    if (!files || !scope || query === undefined) return;
    let cancelled = false;
    const pending = new Set<string>();
    const load = async (directory: string) => {
      if (pending.has(directory)) return;
      pending.add(directory);
      try {
        const search = await files.searchFiles(scope, directory ? directory + "/" : query, { pathCompletion: true });
        if (cancelled) return;
        if (!directory) {
          setResult({ scope, query, data: new Map([["", search.files]]), expanded: new Set(), hasMore: search.hasMore, load });
        } else {
          setResult((tree) => tree && { ...tree, data: new Map(tree.data).set(directory, search.files) });
        }
      } catch (error) {
        if (cancelled) return;
        if (!directory) setResult(null);
        else setResult((tree) => {
          if (!tree) return tree;
          const expanded = new Set(tree.expanded);
          expanded.delete(directory);
          return { ...tree, expanded };
        });
        toast.error("文件列表加载失败", { description: userFacingError(error, "请检查工作区后重试。") });
      } finally {
        pending.delete(directory);
      }
    };
    const timer = setTimeout(() => void load(""), query && !query.endsWith("/") ? 20 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [files, scope, query]);

  const tree = result && result.scope === scope && result.query === query ? result : undefined;
  const rows = useMemo(() => tree ? visibleRows(tree) : [], [tree]);
  function toggle(directory: string) {
    if (!tree) return;
    if (!tree.expanded.has(directory) && !tree.data.has(directory)) tree.load(directory);
    setResult((current) => {
      if (!current) return current;
      const expanded = new Set(current.expanded);
      if (!expanded.delete(directory)) expanded.add(directory);
      return { ...current, expanded };
    });
  }
  return {
    rows,
    toggle,
    hasMore: tree?.hasMore ?? false,
    loading: !!files && !!scope && query !== undefined && !tree && result !== null,
    failed: result === null,
  };
}
