import type { GitReviewFile } from "@omnibuddy/contracts";

export type LoadPatch = (index: number) => Promise<GitReviewFile>;

// One cache per Git list revision. Re-opening a file reuses any pending read.
// Limit retained patch text as well as the number of entries for large repositories.
export function cachePatches(load: LoadPatch): LoadPatch {
  const pending = new Map<number, Promise<GitReviewFile>>();
  const cache = new Map<number, { file: GitReviewFile; cost: number }>();
  let size = 0;
  return (index) => {
    const cached = cache.get(index);
    if (cached) {
      cache.delete(index);
      cache.set(index, cached);
      return Promise.resolve(cached.file);
    }
    const current = pending.get(index);
    if (current) return current;
    const request = load(index).then((file) => {
      let cost = 0;
      for (const hunk of file.hunks ?? []) {
        for (const line of hunk.lines) cost += line.length + 16;
      }
      cache.set(index, { file, cost });
      size += cost;
      for (const [key, item] of cache) {
        if (cache.size <= 32 && size <= 4 * 1024 * 1024) break;
        size -= item.cost;
        cache.delete(key);
      }
      return file;
    }).finally(() => pending.delete(index));
    pending.set(index, request);
    return request;
  };
}
