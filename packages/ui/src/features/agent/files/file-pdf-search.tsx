import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { AppIcon } from "@/components/app/app-icon";
import { useFindInputKeyDown } from "../use-text-search";
import { FileAction } from "./file-panel-controls";
import type { FileFinder } from "./file-panel-state";

type HitPage = { page: number; offset: number; count: number };
type Selection = { page: number; index: number; withinPage: number };

function expression(query: string) {
  const words = query.split(/\s+/).map((word) => word.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"));
  return new RegExp(words.join("\\s+"), "giu");
}

// PDF.js splits text into runs, sometimes in the middle of a word. Map the
// joined page back to DOM ranges without rewriting the selectable text layer.
function highlightPage(layer: HTMLElement, query: string, current?: number) {
  const nodes: { node: Text; start: number }[] = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) text += "\n";
    if (!(node instanceof Text) || !node.length) continue;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  const matches = typeof Highlight === "undefined" ? undefined : new Highlight();
  let selected: Range | undefined;
  let index = 0;
  let cursor = 0;
  for (const match of text.matchAll(expression(query))) {
    const end = match.index + match[0].length;
    while (cursor + 1 < nodes.length && nodes[cursor + 1].start <= match.index) cursor++;
    const range = new Range();
    range.setStart(nodes[cursor].node, match.index - nodes[cursor].start);
    while (cursor + 1 < nodes.length && nodes[cursor + 1].start < end) cursor++;
    range.setEnd(nodes[cursor].node, end - nodes[cursor].start);
    if (index++ === current) selected = range;
    else matches?.add(range);
  }
  if (matches) {
    CSS.highlights.set("pdf-match", matches);
    if (selected) CSS.highlights.set("pdf-current", new Highlight(selected));
  }
  return selected;
}

export function PdfSearch({ pdf, page, reader, layerRevision, goTo, finder, onClose }: {
  pdf: PDFDocumentProxy;
  page: number;
  reader: RefObject<HTMLDivElement | null>;
  layerRevision: number;
  goTo: (page: number) => void;
  finder: FileFinder;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const query = value.trim();
  const [result, setResult] = useState({ count: 0, scanned: 0 });
  const [selected, setSelected] = useState<Selection>();
  const revealed = useRef<Selection | undefined>(undefined);
  const pages = useRef<HitPage[]>([]);
  const texts = useRef(new Map<number, string>());
  const first = useEffectEvent((target: number) => {
    setSelected({ page: target, index: 0, withinPage: 0 });
    goTo(target);
  });

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [finder]);

  // Index text only on demand. Keep counts per page and create ranges only
  // for the rendered page, even for a frequent term in a long document.
  useEffect(() => {
    setResult({ count: 0, scanned: 0 });
    setSelected(undefined);
    pages.current = [];
    if (!query) return;
    let active = true;
    const pattern = expression(query);
    async function scan() {
      let count = 0;
      let failed = 0;
      let lastUpdate = performance.now();
      for (let number = 1; number <= pdf.numPages && active; number++) {
        let text = texts.current.get(number);
        if (text === undefined) {
          try {
            const target = await pdf.getPage(number);
            if (!active) return;
            const content = await target.getTextContent({ includeMarkedContent: true });
            if (!active) return;
            text = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
            texts.current.set(number, text);
          } catch {
            if (!active) return;
            failed++;
            text = "";
          }
        }
        const hits = text.match(pattern)?.length ?? 0;
        const firstPageWithHits = count === 0 && hits > 0;
        if (hits) {
          pages.current.push({ page: number, offset: count, count: hits });
          if (firstPageWithHits) first(number);
          count += hits;
        }
        if (firstPageWithHits || number === pdf.numPages || performance.now() - lastUpdate > 80) {
          setResult({ count, scanned: number });
          if (number !== pdf.numPages) await new Promise((resolve) => window.setTimeout(resolve, 0));
          lastUpdate = performance.now();
        }
      }
      if (active && failed) toast.error(failed + " 页 PDF 文字无法读取，已搜索其余页面");
    }
    const timer = window.setTimeout(() => void scan(), 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [pdf, query]);

  useLayoutEffect(() => {
    const layer = reader.current?.querySelector<HTMLElement>(".textLayer");
    const viewport = layer?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!layer || !viewport || !query || !selected) return;
    const range = highlightPage(layer, query, selected.page === page ? selected.withinPage : undefined);
    if (range && revealed.current !== selected) {
      const box = viewport.getBoundingClientRect();
      const hit = range.getBoundingClientRect();
      viewport.scrollTop += hit.top - box.top - (box.height - hit.height) / 2;
      if (hit.left < box.left || hit.right > box.right) viewport.scrollLeft += hit.left - box.left - 24;
      revealed.current = selected;
    }
    return () => {
      CSS.highlights?.delete("pdf-match");
      CSS.highlights?.delete("pdf-current");
    };
  }, [query, page, selected, layerRevision, reader]);

  function move(direction: number) {
    input.current?.focus();
    if (!result.count || !selected) return;
    const index = (selected.index + direction + result.count) % result.count;
    const hit = pages.current.find((item) => index < item.offset + item.count);
    if (!hit) return;
    setSelected({ page: hit.page, index, withinPage: index - hit.offset });
    goTo(hit.page);
  }
  const onKeyDown = useFindInputKeyDown(move);
  const pending = result.scanned < pdf.numPages;
  return (
    <div role="search" aria-label="PDF 全文搜索" className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border/70 px-1 text-xs">
      <AppIcon icon={Search} className="mx-1.5 size-3.5 text-muted-foreground" aria-hidden />
      <input ref={input} value={value} aria-label="搜索 PDF 全文" placeholder="搜索 PDF 全文"
        className="min-w-0 flex-1 bg-transparent px-1 outline-none placeholder:text-muted-foreground"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown} />
      <span aria-live="polite" className="px-1 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        {query && (selected ? (selected.index + 1) + "/" + result.count + (pending ? "+" : "")
          : pending ? "搜索中 " + result.scanned + "/" + pdf.numPages : "无匹配")}
      </span>
      <FileAction icon={ChevronUp} label="上一个匹配项" shortcut="find.previous" disabled={!result.count} onClick={() => move(-1)} />
      <FileAction icon={ChevronDown} label="下一个匹配项" shortcut="find.next" disabled={!result.count} onClick={() => move(1)} />
      <FileAction icon={X} label="关闭文件查找" shortcut="file.closeSearch" onClick={onClose} />
    </div>
  );
}
