import { createContext, useContext, type ReactNode } from "react";
import { defaultRemarkPlugins, type ExtraProps, type StreamdownProps } from "streamdown";
import { FileLink } from "./files/file-link";
import type { FilePanelStore } from "./files/file-panel-state";
import { fileLocation, parseFileReference } from "./files/file-reference";

type MarkdownNode = {
  type: string;
  url?: string;
  value?: string;
  children?: MarkdownNode[];
  data?: Record<string, unknown>;
};

// Inspect Markdown before Streamdown hardens URLs. Ordinary links still go through
// its default renderer and safety checks. Never interpret fenced code as a path.
function link(reference: string, children: MarkdownNode[]): MarkdownNode {
  return {
    type: "link",
    url: reference,
    children,
    data: { hName: "file-reference", hProperties: { reference } },
  };
}

// Keep surrounding Chinese prose outside a path even without a separating space.
const candidate = new RegExp(String.raw`(?<![\p{L}\p{N}_.@/\\%:+-])(?:\p{Script=Han}+(?=[a-z_]))?((?:file:\/\/\/)?(?:\/?[a-z]:[/\\])?[\p{L}\p{N}_.@%+~\\/-]+${fileLocation.source}?)(?![\w@/\\%+#-])`, "giu");

function linkText(node: MarkdownNode, cwd: string) {
  const text = node.value ?? "";
  const parts: MarkdownNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(candidate)) {
    const value = match[1].replace(/\.+$/, "").replace(/(\.[\w-]+)\p{Script=Han}+$/u, "$1");
    if (!parseFileReference(value, cwd)) continue;
    const start = match.index + match[0].length - match[1].length;
    if (start > cursor) parts.push({ type: "text", value: text.slice(cursor, start) });
    parts.push(link(value, [{ type: "text", value }]));
    cursor = start + value.length;
  }
  if (!parts.length) return node;
  if (cursor < text.length) parts.push({ type: "text", value: text.slice(cursor) });
  return parts;
}

function linkFiles(node: MarkdownNode, cwd: string): MarkdownNode | MarkdownNode[] {
  if (node.type === "link" && node.url) {
    if (parseFileReference(node.url, cwd, true)) return link(node.url, node.children ?? []);
    // A rejected local path must not be handed off to an external browser.
    if (/^(?:file:|[a-z]:[\\/]|[\\/]|\.{1,2}[\\/]|~[\\/])/i.test(node.url)) return node.children ?? [];
    return node;
  }
  if (node.type === "inlineCode") {
    return node.value && parseFileReference(node.value, cwd) ? link(node.value, [node]) : node;
  }
  if (node.type === "text") return linkText(node, cwd);
  if (node.children && node.type !== "linkReference") {
    node.children = node.children.flatMap((child) => linkFiles(child, cwd));
  }
  return node;
}

export const fileLinkTags = { "file-reference": ["reference"] };

function remarkFileReferences({ cwd }: { cwd: string }) {
  return (tree: MarkdownNode) => { linkFiles(tree, cwd); };
}

export function fileNavigation(store: FilePanelStore, cwd: string) {
  // Streamdown caches processors by plugin name and serialized options.
  const remarkPlugins: StreamdownProps["remarkPlugins"] = [
    ...Object.values(defaultRemarkPlugins), [remarkFileReferences, { cwd }],
  ];
  return { store, cwd, remarkPlugins };
}

export const FileNavigationContext = createContext<ReturnType<typeof fileNavigation> | undefined>(undefined);

export function ResponseFileLink({ reference, children }: ExtraProps & { reference?: unknown; children?: ReactNode }) {
  const navigation = useContext(FileNavigationContext);
  // An allowed HTML tag can also come directly from the model.
  if (!navigation || typeof reference !== "string") return children;
  const target = parseFileReference(reference, navigation.cwd, true);
  if (!target) return children;
  return <FileLink store={navigation.store} target={target} reference={reference}>{children}</FileLink>;
}
