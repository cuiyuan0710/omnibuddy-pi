import {
  matchesShortcut, shortcutAvailable, shortcutConflicts, shortcutIds, shortcutsFor,
  type AppShortcut, type LocalShortcutScope, type ShortcutPlatform, type WindowControls, type WindowShortcut,
} from "@omnibuddy/contracts";

const modal = '[aria-modal="true"], [data-slot="dialog-content"][data-open], [data-slot="alert-dialog-content"][data-open], [data-slot="sheet-content"][data-open]';
const localControl = '[data-slot="command"], [role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]';

function keyboardInput(event: KeyboardEvent) {
  return {
    key: event.key, code: event.code, control: event.ctrlKey, meta: event.metaKey,
    shift: event.shiftKey, alt: event.altKey, isComposing: event.isComposing,
  };
}

type Registration = {
  action: AppShortcut;
  run: () => void;
  target?: { current: HTMLElement | null };
};

/** One registry per workspace. Focused file commands precede conversation and workspace commands. */
export function createShortcutManager(platform: ShortcutPlatform, files: boolean, controls?: WindowControls) {
  const shortcuts = shortcutsFor(platform);
  const registrations = new Set<Registration>();

  function register(binding: Registration) {
    if (!shortcutAvailable(shortcuts[binding.action], { files })) return;
    registrations.add(binding);
    return () => { registrations.delete(binding); };
  }

  function dispatch(source: KeyboardEvent | WindowShortcut) {
    const event = typeof source === "string" ? undefined : source;
    if (event?.defaultPrevented || event?.isComposing) return;
    const input = event && keyboardInput(event);
    const target = event?.target instanceof Element ? event.target : document.activeElement;
    let selected: Registration | undefined;
    let priority = -1;
    for (const binding of registrations) {
      const definition = shortcuts[binding.action];
      // Electron already consumed forwarded keys in before-input-event.
      if (input) {
        if (controls && definition.forward) continue;
        if (!matchesShortcut(definition, input)) continue;
      } else if (source !== binding.action) continue;
      if (binding.target && !binding.target.current?.contains(target)) continue;
      const rank = definition.scope === "file" ? 2 : definition.scope === "conversation" ? 1 : 0;
      if (rank > priority) {
        priority = rank;
        selected = binding;
      }
    }
    if (!selected || target?.closest(localControl) || document.querySelector(modal)) return;
    event?.preventDefault();
    if (!event?.repeat || shortcuts[selected.action].repeat) selected.run();
  }

  function listen() {
    if (import.meta.env.DEV) {
      for (const conflict of shortcutConflicts(shortcuts)) console.warn("快捷键冲突", conflict);
    }
    const unsubscribe = controls?.subscribeShortcut(dispatch);
    window.addEventListener("keydown", dispatch);
    return () => {
      window.removeEventListener("keydown", dispatch);
      unsubscribe?.();
    };
  }

  // Native input and tab semantics stay on their own elements, before window bubbling.
  function matchLocal(scope: LocalShortcutScope, event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;
    const input = keyboardInput(event);
    const action = shortcutIds.find((id) => shortcuts[id].scope === scope && matchesShortcut(shortcuts[id], input));
    if (action && event.repeat && !shortcuts[action].repeat) {
      event.preventDefault();
      return;
    }
    return action;
  }

  return { shortcuts, register, listen, matchLocal };
}
