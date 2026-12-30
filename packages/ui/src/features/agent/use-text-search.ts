import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLocalShortcut } from "@/hooks/use-shortcut";
import "@/styles/search-highlights.css";

const FILE_MATCH_LIMIT = 5000;

export function useFindInputKeyDown(move: (direction: number) => void) {
  const matchShortcut = useLocalShortcut("findInput");
  return (event: KeyboardEvent<HTMLInputElement>) => {
    const action = matchShortcut(event);
    if (action !== "find.previous" && action !== "find.next") return;
    event.preventDefault();
    move(action === "find.previous" ? -1 : 1);
  };
}

// Inline Markdown and syntax highlighting can split one match across several text nodes.
function findMatches(roots: Iterable<Element>, query: string, limit: number) {
  const expression = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), "giu");
  const ranges: Range[] = [];
  let block: Element | null = null;
  let nodes: Text[] = [];

  function flush() {
    const text = nodes.map((node) => node.data).join("");
    let index = 0;
    let offset = 0;
    for (const match of text.matchAll(expression)) {
      if (ranges.length >= limit) break;
      const start = match.index;
      const end = start + match[0].length;
      while (offset + nodes[index].length <= start) offset += nodes[index++].length;
      const range = new Range();
      range.setStart(nodes[index], start - offset);
      while (offset + nodes[index].length < end) offset += nodes[index++].length;
      range.setEnd(nodes[index], end - offset);
      ranges.push(range);
    }
    nodes = [];
  }

  for (const message of roots) {
    const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest('button:not([data-file-reference]), svg, [hidden], [aria-hidden="true"], .sr-only, .katex-mathml')) continue;
      const next = parent.closest("p, div, pre, li, th, td, h1, h2, h3, h4, h5, h6");
      if (next !== block) flush();
      if (ranges.length >= limit) return ranges;
      block = next;
      nodes.push(node as Text);
    }
  }
  flush();
  return ranges;
}

// File and conversation searches can coexist. Keep their highlight sets and
// selection indices independent, even as syntax highlighting replaces nodes.
export function useTextSearch(
  scope: "file" | "conversation",
  query: string,
  getContent: () => HTMLElement | null | undefined,
  reveal: (range: Range) => void,
) {
  const matchKey = scope + "-match";
  const currentKey = scope + "-current";
  const limit = scope === "file" ? FILE_MATCH_LIMIT : Infinity;
  const [count, setCount] = useState(0);
  const [current, setCurrent] = useState(0);
  const ranges = useRef<Range[]>([]);
  const selected = useRef(0);
  const [hasMore, setHasMore] = useState(false);

  function select(index: number, scroll: boolean) {
    const range = ranges.current[index];
    selected.current = index;
    setCurrent(index);
    if (typeof Highlight !== "undefined") {
      if (range) {
        const active = new Highlight(range);
        active.priority = 1;
        CSS.highlights.set(currentKey, active);
      } else CSS.highlights.delete(currentKey);
    }
    if (range && scroll) reveal(range);
  }

  useLayoutEffect(() => {
    const content = getContent();
    if (!content || !query) {
      setCount(0);
      setHasMore(false);
      return;
    }
    let timer: number | undefined;
    function refresh() {
      timer = undefined;
      const firstMatch = !ranges.current.length;
      const roots = scope === "file" ? [content!] : content!.querySelectorAll(".is-user .chat-text, .assistant-response");
      ranges.current = findMatches(roots, query, limit + 1);
      setHasMore(ranges.current.length > limit);
      if (ranges.current.length > limit) ranges.current.pop();
      setCount(ranges.current.length);
      if (typeof Highlight !== "undefined") {
        const matches = new Highlight();
        for (const range of ranges.current) matches.add(range);
        CSS.highlights.set(matchKey, matches);
      }
      select(Math.min(selected.current, Math.max(0, ranges.current.length - 1)), firstMatch);
    }
    refresh();
    const observer = new MutationObserver(() => {
      if (timer === undefined) timer = window.setTimeout(refresh, 120);
    });
    observer.observe(content, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      ranges.current = [];
      selected.current = 0;
      CSS.highlights?.delete(matchKey);
      CSS.highlights?.delete(currentKey);
    };
  }, [scope, query]);

  function move(direction: number) {
    if (count) select((selected.current + direction + count) % count, true);
  }

  return { count, current, move, hasMore };
}
