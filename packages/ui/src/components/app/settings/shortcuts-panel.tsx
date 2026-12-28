import type { ReactNode } from "react";
import { shortcutAvailable, shortcutIds, type ShortcutId, type UiRuntime } from "@omnibuddy/contracts";
import { ShortcutKeys } from "@/components/app/shortcut-keys";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useShortcuts } from "@/hooks/use-shortcut";
import { useDevToolsAvailable } from "@/hooks/use-window-controls";

function ShortcutGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-sm font-medium">{title}</h3>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <dl className="corner-squircle divide-y divide-foreground/10 rounded-xl border bg-muted/60 px-3 py-0.5 sm:px-5">
        {children}
      </dl>
    </div>
  );
}

function ShortcutRow({ action }: { action: ShortcutId }) {
  const { label, keys } = useShortcuts()[action];
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1.5 py-3 text-[13px]">
      <dt>{label}</dt>
      <dd className="ml-auto flex max-w-full">
        <span className="sr-only">{keys.map((key) => key === "Meta" ? "Command" : key).join(" + ")}</span>
        <ShortcutKeys action={action} className="flex-wrap justify-end" />
      </dd>
    </div>
  );
}

export function ShortcutsPanel({ runtime }: { runtime: UiRuntime }) {
  const shortcuts = useShortcuts();
  const devTools = useDevToolsAvailable(runtime.windowControls);
  const capabilities = { files: Boolean(runtime.files), devTools };
  const groups = new Map<string, ShortcutId[]>();
  for (const action of shortcutIds) {
    const definition = shortcuts[action];
    const { group, scope } = definition;
    if (!group || (scope === "window" && !runtime.windowControls) || !shortcutAvailable(definition, capabilities)) continue;
    const rows = groups.get(group) ?? [];
    rows.push(action);
    groups.set(group, rows);
  }

  return (
    <ScrollArea
      render={<section />}
      aria-label="快捷键"
      className="h-full min-h-0 min-w-0 flex-1"
      viewportClassName="overscroll-contain"
      contentProps={{ className: "space-y-6 px-4 pt-1 pb-6 sm:px-6 sm:pt-1.5", style: { minWidth: 0 } }}
    >
      {Array.from(groups, ([title, actions]) => (
        <ShortcutGroup key={title} title={title} hint={title === "标签页" ? "焦点在标签页上时" : undefined}>
          {actions.map((action) => <ShortcutRow key={action} action={action} />)}
        </ShortcutGroup>
      ))}
    </ScrollArea>
  );
}
