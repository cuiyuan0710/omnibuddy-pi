import type { HostPlatform } from "./window-chrome.js";

export type ShortcutPlatform = HostPlatform | "web" | "web-mac";
type ShortcutKeys = readonly [string] | readonly ["Control" | "Meta" | "Shift", string]
  | readonly ["Control" | "Meta", "Shift", string];
export type LocalShortcutScope = "tabs" | "prompt" | "findInput";
type AppShortcutScope = "workspace" | "conversation" | "file";

export interface ShortcutDefinition {
  label: string;
  group?: "导航" | "标签页" | "对话输入" | "查找" | "窗口";
  scope: AppShortcutScope | LocalShortcutScope | "window";
  keys: ShortcutKeys;
  alternatives?: readonly ShortcutKeys[];
  requires?: "files" | "devTools";
  /** The desktop window consumes this key and forwards the action over IPC. */
  forward?: boolean;
  repeat?: boolean;
  planned?: boolean;
  unavailable?: boolean;
}

/** Resolve against the client, independently of the workspace's local or remote OS. */
function defineShortcuts(platform: ShortcutPlatform) {
  const web = platform === "web" || platform === "web-mac";
  const mod = platform === "darwin" || platform === "web-mac" ? "Meta" : "Control";
  const search = [mod, "F"] as const;
  const closeSearch = { label: "关闭查找栏", keys: ["Escape"] } as const;
  const view = { group: "窗口", scope: "window", unavailable: web } as const;

  return {
    "panel.review": { label: "审查", group: "导航", scope: "workspace", requires: "files", forward: true, keys: [mod, "D"] },
    "panel.browser": { label: "浏览器", scope: "workspace", planned: true, keys: [mod, "B"] },
    "panel.terminal": { label: "终端", scope: "workspace", planned: true, keys: web ? ["Control", "Shift", "3"] : ["Control", "`"] },
    "file.open": {
      label: "打开文件", group: "导航", scope: "workspace", requires: "files", forward: true,
      keys: web ? ["Control", "Shift", "4"] : [mod, "O"],
    },
    "sidebar.toggle": { label: "显示或隐藏侧栏", group: "导航", scope: "workspace", keys: [mod, "\\"] },

    "tab.previous": { label: "上一个标签页", group: "标签页", scope: "tabs", keys: ["ArrowLeft"], repeat: true },
    "tab.next": { label: "下一个标签页", group: "标签页", scope: "tabs", keys: ["ArrowRight"], repeat: true },
    "tab.first": { label: "第一个标签页", group: "标签页", scope: "tabs", keys: ["Home"], repeat: true },
    "tab.last": { label: "最后一个标签页", group: "标签页", scope: "tabs", keys: ["End"], repeat: true },
    "tab.close": { label: "关闭当前标签页", group: "标签页", scope: "tabs", keys: ["Delete"] },
    "prompt.send": { label: "发送消息，执行中排队", group: "对话输入", scope: "prompt", keys: ["Enter"] },
    "prompt.steer": { label: "引导当前任务", group: "对话输入", scope: "prompt", keys: [mod, "Enter"],
      alternatives: mod === "Meta" ? [["Control", "Enter"]] : [] },
    "prompt.newline": { label: "换行", group: "对话输入", scope: "prompt", keys: ["Shift", "Enter"], repeat: true },
    "prompt.attach": { label: "添加图片和文件", group: "对话输入", scope: "prompt", keys: [mod, "U"] },

    "conversation.search": { label: "搜索当前对话", group: "查找", scope: "conversation", keys: search },
    "file.search": { label: "搜索当前文件（焦点在文件区时）", group: "查找", scope: "file", requires: "files", keys: search },
    "file.goToLine": { label: "跳转到文本文件中的指定行", group: "查找", scope: "file", requires: "files", keys: [mod, "G"] },
    "find.previous": { label: "上一个匹配项", group: "查找", scope: "findInput", keys: ["Shift", "Enter"], repeat: true },
    "find.next": { label: "下一个匹配项", group: "查找", scope: "findInput", keys: ["Enter"], repeat: true },
    "conversation.closeSearch": { ...closeSearch, group: "查找", scope: "conversation" },
    "file.closeSearch": { ...closeSearch, scope: "file", requires: "files" },

    reload: { ...view, label: "重新加载", keys: [mod, "R"] },
    toggleDevTools: { ...view, label: "开发者工具", requires: "devTools", keys: [mod, "Shift", "I"] },
    zoomIn: {
      ...view, label: "放大", keys: [mod, "="], repeat: true,
      alternatives: [[mod, "+"], [mod, "Shift", "+"], [mod, "Shift", "="]],
    },
    zoomOut: { ...view, label: "缩小", keys: [mod, "-"], repeat: true },
    resetZoom: { ...view, label: "重置缩放", keys: [mod, "0"], repeat: true },
    quit: { ...view, label: "退出应用", keys: ["Control", "Q"], unavailable: web || platform === "darwin" },
  } as const satisfies Record<string, ShortcutDefinition>;
}

type Definitions = ReturnType<typeof defineShortcuts>;
export type ShortcutId = keyof Definitions;
type MatchingIds<T> = { [K in ShortcutId]: Definitions[K] extends T ? K : never }[ShortcutId];
export type WindowShortcut = MatchingIds<{ forward: true }>;
export type WindowAction = MatchingIds<{ scope: "window" }>;
export type AppShortcut = Exclude<MatchingIds<{ scope: AppShortcutScope }>, MatchingIds<{ planned: true }>>;
export type ShortcutMap = Readonly<Record<ShortcutId, ShortcutDefinition>>;

export const shortcutIds = Object.keys(defineShortcuts("web")) as readonly ShortcutId[];

export function shortcutsFor(platform: ShortcutPlatform): ShortcutMap {
  return defineShortcuts(platform);
}

export function shortcutAvailable(definition: ShortcutDefinition, capabilities: { files?: boolean; devTools?: boolean }) {
  return !definition.unavailable && !definition.planned && (!definition.requires || Boolean(capabilities[definition.requires]));
}

/** Both Electron.Input and the normalized DOM event use these fields. */
interface ShortcutInput {
  key: string;
  code: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
  isComposing: boolean;
}

function matchesKeys(keys: ShortcutKeys, input: ShortcutInput) {
  if (input.control !== keys.includes("Control") || input.meta !== keys.includes("Meta") || input.shift !== keys.includes("Shift")) return false;
  const key = keys[keys.length - 1];
  if (input.key.toUpperCase() === key.toUpperCase()) return true;
  // Respect remapped Latin letters. Shifted digits and non-Latin layouts need physical key codes.
  if (/^[a-z]$/i.test(input.key)) return false;
  if (/^[A-Z]$/.test(key)) return input.code === "Key" + key;
  if (/^\d$/.test(key)) return input.code === "Digit" + key;
  if (key === "\\") return input.code === "Backslash";
  return key === "`" && input.code === "Backquote";
}

export function matchesShortcut(definition: ShortcutDefinition, input: ShortcutInput) {
  if (input.alt || input.isComposing || definition.planned || definition.unavailable) return false;
  return matchesKeys(definition.keys, input) || Boolean(definition.alternatives?.some((keys) => matchesKeys(keys, input)));
}

/** Focus scopes can share keys. Native window commands consume them before any UI scope. */
export function shortcutConflicts(shortcuts: ShortcutMap) {
  const conflicts: string[] = [];
  const used = new Map<string, ShortcutId[]>();
  for (const id of shortcutIds) {
    const definition = shortcuts[id];
    if (definition.unavailable) continue;
    for (const keys of [definition.keys, ...(definition.alternatives ?? [])]) {
      const key = keys.join("+").toUpperCase();
      const previous = used.get(key) ?? [];
      for (const other of previous) {
        const scope = shortcuts[other].scope;
        if (other !== id && (scope === definition.scope || scope === "window" || definition.scope === "window")) {
          conflicts.push(`${keys.join("+")}: ${other} (${scope}), ${id} (${definition.scope})`);
        }
      }
      previous.push(id);
      used.set(key, previous);
    }
  }
  return conflicts;
}
