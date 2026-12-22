import { useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { AppIcon } from "@/components/app/app-icon";
import { Button } from "@/components/ui/button";
import { useTextSearch } from "./use-text-search";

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
  const { count, current, move: moveMatch } = useTextSearch("conversation", query,
    () => conversation.current?.contentRef.current,
    (range) => { if (conversation.current) revealMatch(conversation.current, range); },
  );

  function move(direction: number) {
    moveMatch(direction);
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
