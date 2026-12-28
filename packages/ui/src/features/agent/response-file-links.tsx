import { createContext, useContext, type ReactNode } from "react";
import { defaultRemarkPlugins, type ExtraProps, type StreamdownProps } from "streamdown";
import { FileLink } from "./files/file-link";
import type { FilePanelStore } from "./files/file-panel-state";
import { parseFileReference } from "./files/file-reference";

type MarkdownNode = {
  type: string;
  url?: string;
  value?: string;
  children?: MarkdownNode[];
  data?: Record<string, unknown>;
};

// Only explicit Markdown links can open workspace files. Leave web links to Streamdown.
function linkFiles(node: MarkdownNode, cwd: string): MarkdownNode | MarkdownNode[] {
  // Reserve the internal tag for links created below.
  if (node.type === "html" && /<\/?file-reference\b/i.test(node.value ?? "")) {
    node.type = "text";
    return node;
  }
  if (node.type === "link" && node.url) {
    if (parseFileReference(node.url, cwd)) {
      node.data = { ...node.data, hName: "file-reference", hProperties: { reference: node.url } };
      return node;
    }
    // A rejected local path must not be handed off to an external browser.
    if (/^(?:file:|[a-z]:[\\/]|[\\/]|\.{1,2}[\\/]|~[\\/])/i.test(node.url)) return node.children ?? [];
    return node;
  }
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
  if (!navigation || typeof reference !== "string") return children;
  const target = parseFileReference(reference, navigation.cwd);
  if (!target) return children;
  return <FileLink store={navigation.store} target={target} reference={reference}>{children}</FileLink>;
}
