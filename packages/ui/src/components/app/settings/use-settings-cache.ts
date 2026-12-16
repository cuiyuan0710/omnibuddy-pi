import { useCallback, useMemo, useRef, useState } from "react";

const FRESH_FOR_MS = 30_000;

type Entry<T> = { value?: T; updatedAt: number; failed?: boolean };

/** Panel-scoped data. Switching tabs keeps the last result visible during a refresh. */
export function useSettingsCache<T>() {
  const [entries, setEntries] = useState<Record<string, Entry<T>>>({});
  const latest = useRef(entries);
  const pending = useRef(new Map<string, Promise<T>>());

  const get = useCallback((key: string) => latest.current[key]?.value, []);
  const publish = useCallback((key: string, entry: Entry<T>) => {
    pending.current.delete(key);
    latest.current = { ...latest.current, [key]: entry };
    setEntries(latest.current);
  }, []);
  const put = useCallback((key: string, value: T) => {
    publish(key, { value, updatedAt: Date.now() });
  }, [publish]);

  const load = useCallback(async (key: string, read: () => Promise<T>, force = false) => {
    const previous = latest.current[key];
    if (!force && (pending.current.has(key) || (previous && Date.now() - previous.updatedAt < FRESH_FOR_MS))) return;

    // A newer read or a successful edit supersedes an outstanding read for this key.
    const request = Promise.resolve().then(read);
    pending.current.set(key, request);
    try {
      const value = await request;
      if (pending.current.get(key) === request) put(key, value);
    } catch (error) {
      if (pending.current.get(key) !== request) return;
      publish(key, { value: previous?.value, updatedAt: 0, failed: true });
      throw error;
    }
  }, [publish, put]);

  return useMemo(() => ({ entries, get, put, load }), [entries, get, put, load]);
}

export type SettingsCache<T> = ReturnType<typeof useSettingsCache<T>>;
