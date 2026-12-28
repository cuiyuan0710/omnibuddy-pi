import { renderAsync } from "docx-preview";
import { checkArchive } from "../shared/archive";
import { restrictDocumentLinks } from "../shared/document-links";

const pageStyle = `
  :host { all: initial; display: block; width: max-content; user-select: text; color-scheme: light; }
  .docx-wrapper { width: max-content; background: transparent; padding: 2px; gap: 16px; }
  .docx-wrapper > section.docx { width: 8.5in; margin: 0; box-shadow: 0 1px 4px #0f172a22; }
  a[role=link] { cursor: pointer; }
`;

type PaperSize = { naturalWidth: number; naturalHeight: number };

export async function openWord(data: ArrayBuffer, format: "docx" | "doc", signal: AbortSignal) {
  if (format === "doc") {
    const { convertLegacyDoc } = await import("./legacy-doc");
    signal.throwIfAborted();
    data = await convertLegacyDoc(data);
  }
  signal.throwIfAborted();
  checkArchive(data);
  const body = document.createElement("div");
  // renderAsync can't be interrupted. Finish offscreen and only attach the
  // result if the original tab is still reading this revision.
  await renderAsync(data, body, undefined, {
    breakPages: true,
    ignoreLastRenderedPageBreak: true,
    experimental: true,
    renderAltChunks: false,
    renderComments: false,
    renderChanges: false,
    useBase64URL: true,
  });
  signal.throwIfAborted();
  if (!body.querySelector("section.docx")) throw new Error("文档没有可显示的页面");
  restrictDocumentLinks(body);
  const styles = document.createElement("style");
  styles.textContent = pageStyle;
  const paper = document.createElement("div");
  paper.attachShadow({ mode: "open" }).append(body, styles);
  return {
    kind: "word" as const,
    mount(container: HTMLElement, onSize: (size: PaperSize) => void) {
      container.append(paper);
      let width = 0, height = 0;
      const measure = () => {
        if (!paper.offsetWidth || !paper.offsetHeight || (width === paper.offsetWidth && height === paper.offsetHeight)) return;
        width = paper.offsetWidth;
        height = paper.offsetHeight;
        onSize({ naturalWidth: width, naturalHeight: height });
      };
      const observer = new ResizeObserver(measure);
      observer.observe(paper);
      measure();
      return () => {
        observer.disconnect();
        paper.remove();
      };
    },
  };
}

export type WordDocument = Awaited<ReturnType<typeof openWord>>;
