import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { AppIcon } from "@/components/app/app-icon";
import { Button } from "@/components/ui/button";

const MATCH = "conversation-match";
const CURRENT = "conversation-current";

// Inline Markdown and syntax highlighting can split one match across several text nodes.
function findMatches(content: HTMLElement, query: string) {
  const expression = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), "giu");
  const ranges: Range[] = [];
  let block: Element | null = null;
  let nodes: Text[] = [];

  function flush() {
    const text = nodes.map((node) => node.data).join("");
    let index = 0;
    let offset = 0;
    for (const match of text.matchAll(expression)) {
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

  for (const message of content.querySelectorAll(".is-user .chat-text, .assistant-response")) {
    const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest('button, svg, [hidden], [aria-hidden="true"], .sr-only, .katex-mathml')) continue;
      const next = parent.closest("p, div, pre, li, th, td, h1, h2, h3, h4, h5, h6");
      if (next !== block) flush();
      block = next;
      nodes.push(node as Text);
    }
  }
  flush();
  return ranges;
}

function revealMatch(context: StickToBottomContext, range: Range) {
  const viewport = context.scrollRef.current;
  if (!viewport) return;
  // Code blocks and tables have their own scroll areas inside the conversation.
  const nested = range.startContainer.parentElement?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (nested && nested !== viewport) {
    const box = nested.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    if (match.top < box.top || match.bottom > box.bottom) nested.scrollTop += match.top - box.top - box.height / 2;
    if (match.left < box.left || match.right > box.right) nested.scrollLeft += match.left - box.left - 12;
  }
  const box = viewport.getBoundingClientRect();
  const match = range.getBoundingClientRect();
  const target = Math.max(0, context.state.scrollTop + match.top - box.top - (box.height - match.height) / 2);
  if (target >= context.state.targetScrollTop) {
    void context.scrollToBottom("instant");
  } else {
    context.stopScroll();
    context.state.scrollTop = target;
  }
}

type SearchProps = {
  input: RefObject<HTMLInputElement | null>;
  conversation: RefObject<StickToBottomContext | null>;
  onClose: () => void;
};

const control = "rounded-md text-muted-foreground transition-none hover:bg-foreground/10 hover:text-foreground";

export function ConversationSearch({ input, conversation, onClose }: SearchProps) {
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(0);
  const [current, setCurrent] = useState(0);
  const ranges = useRef<Range[]>([]);
  const selected = useRef(0);

  function select(index: number, scroll: boolean) {
    const range = ranges.current[index];
    selected.current = index;
    setCurrent(index);
    if (typeof Highlight !== "undefined") {
      if (range) {
        const active = new Highlight(range);
        active.priority = 1;
        CSS.highlights.set(CURRENT, active);
      } else CSS.highlights.delete(CURRENT);
    }
    if (range && conversation.current && scroll) revealMatch(conversation.current, range);
  }

  useLayoutEffect(() => {
    const content = conversation.current?.contentRef.current;
    if (!content || !query) {
      setCount(0);
      return;
    }
    let timer: number | undefined;
    function refresh() {
      timer = undefined;
      const firstMatch = !ranges.current.length;
      ranges.current = findMatches(content!, query);
      setCount(ranges.current.length);
      if (typeof Highlight !== "undefined") {
        const matches = new Highlight();
        for (const range of ranges.current) matches.add(range);
        CSS.highlights.set(MATCH, matches);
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
      CSS.highlights?.delete(MATCH);
      CSS.highlights?.delete(CURRENT);
    };
  }, [conversation, query]);

  function move(direction: number) {
    if (count) select((selected.current + direction + count) % count, true);
    input.current?.focus();
  }

  return (
    <div
      role="search"
      aria-label="当前对话"
      className="corner-squircle absolute top-full right-3 flex h-9 w-[min(22rem,calc(100%_-_1.5rem))] items-center gap-0.5 rounded-xl bg-muted pr-1 pl-2.5 text-sm shadow-md ring-1 ring-foreground/5"
    >
      <AppIcon icon={Search} className="mr-1 text-muted-foreground" aria-hidden />
      <input
        ref={input}
        autoFocus
        aria-label="搜索对话内容"
        placeholder="搜索对话内容"
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span aria-live="polite" className="px-1 text-xs text-muted-foreground tabular-nums">
        {query && (count ? (current + 1) + "/" + count : "无匹配")}
      </span>
      <Button type="button" size="icon-sm" variant="ghost" className={control} aria-label="上一个匹配项" disabled={!count} onClick={() => move(-1)}>
        <ChevronUp aria-hidden />
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" className={control} aria-label="下一个匹配项" disabled={!count} onClick={() => move(1)}>
        <ChevronDown aria-hidden />
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" className={control} aria-label="关闭搜索" onClick={onClose}>
        <X aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}
