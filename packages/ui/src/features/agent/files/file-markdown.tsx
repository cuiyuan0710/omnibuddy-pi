import { memo, type CSSProperties } from "react";
import { Streamdown } from "streamdown";
import { useMarkdownMath } from "@/plugins/use-markdown-math";
import { FileLink } from "./file-link";
import { normalizeFileMath } from "./file-markdown-math";
import type { FilePanelStore } from "./file-panel-state";
import { parseFileReference } from "./file-reference";

export default memo(function FileMarkdown({ text, path, cwd, store, fontSize }: {
  fontSize: number;
  text: string;
  path: string;
  cwd?: string;
  store: FilePanelStore;
}) {
  const markdown = normalizeFileMath(text);
  const math = useMarkdownMath(markdown, "file");
  return (
    <div className="assistant-response file-markdown min-w-0 px-4 py-3 wrap-anywhere select-text"
      style={{ "--chat-font-size": fontSize + "px" } as CSSProperties}>
      <Streamdown
        mode="static"
        plugins={{ math }}
        controls={false}
        skipHtml
        rehypePlugins={[]}
        urlTransform={(url, key, node) => key === "href" && node.tagName === "a" ? url : null}
        components={{
          a: ({ href, children }) => {
            const target = href && parseFileReference(href, cwd ?? "", path);
            if (!target || !href) return <span className="underline">{children}</span>;
            return <FileLink store={store} target={target} reference={decodeURIComponent(href)}>{children}</FileLink>;
          },
          img: ({ alt }) => <span className="text-muted-foreground">[{alt || "图片"}]</span>,
        }}
      >
        {markdown}
      </Streamdown>
    </div>
  );
});
