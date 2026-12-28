import {
  createContext, useCallback, useContext, useEffectEvent, useLayoutEffect, useMemo,
  type KeyboardEvent, type ReactNode, type RefObject,
} from "react";
import type { AppShortcut, LocalShortcutScope, UiRuntime } from "@omnibuddy/contracts";
import { createShortcutManager } from "@/lib/shortcut-manager";

const ShortcutContext = createContext<ReturnType<typeof createShortcutManager> | null>(null);

export function ShortcutProvider({ runtime, children }: { runtime: UiRuntime; children: ReactNode }) {
  const platform = runtime.platform ?? (/Mac|iPhone|iPad/.test(globalThis.navigator?.platform) ? "web-mac" : "web");
  const files = Boolean(runtime.files);
  const controls = runtime.windowControls;
  const manager = useMemo(() => createShortcutManager(platform, files, controls), [platform, files, controls]);
  useLayoutEffect(() => manager.listen(), [manager]);
  return <ShortcutContext value={manager}>{children}</ShortcutContext>;
}

function useShortcutManager() {
  const manager = useContext(ShortcutContext);
  if (!manager) throw new Error("Shortcuts require a ShortcutProvider");
  return manager;
}

export function useShortcuts() {
  return useShortcutManager().shortcuts;
}

export function useShortcut(action: AppShortcut, handler: () => void, {
  enabled = true, target,
}: { enabled?: boolean; target?: RefObject<HTMLElement | null> } = {}) {
  const manager = useShortcutManager();
  const run = useEffectEvent(handler);
  useLayoutEffect(() => {
    if (enabled) return manager.register({ action, run, target });
  }, [manager, action, enabled, target]);
}

export function useLocalShortcut(scope: LocalShortcutScope) {
  const manager = useShortcutManager();
  return useCallback((event: KeyboardEvent) => manager.matchLocal(scope, event.nativeEvent), [manager, scope]);
}
