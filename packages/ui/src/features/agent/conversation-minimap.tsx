import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { PreviewCard } from "@base-ui/react/preview-card";
import type { ConversationHistoryItem, ConversationRun } from "@omnibuddy/contracts";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { isConversationRun, promptLabel, transcriptRows, transcriptTurns } from "./transcript";

const TURN_INSET = 24;
// Keep 64px on either side of the 896px transcript when the sidebar is open.
const MIN_CONVERSATION_WIDTH = 1024;

type MinimapProps = { runs: ConversationRun[] };

function responsePreview(run: ConversationRun) {
  const { answerText, process } = transcriptRows(run);
  const text = answerText || process.slice().reverse().find((row) => row.type === "text")?.text;
  if (!text) {
    if (run.status === "running") return "正在生成回复…";
    if (run.status === "cancelled") return "已取消";
    return run.status === "completed" ? "已完成" : "任务未完成";
  }
  return text.slice(0, 600).trim()
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|\x60/g, "");
}

function TurnPreview({ run, index }: { run: ConversationRun; index: number }) {
  return (
    <HoverCardContent side="right" sideOffset={4} alignOffset={0} className="corner-squircle w-80 animate-none! rounded-xl p-2">
      <div className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">
        {promptLabel(run) || `第 ${index + 1} 轮对话`}
      </div>
      <p className="mt-1 line-clamp-4 leading-6 whitespace-pre-line [overflow-wrap:anywhere]">{responsePreview(run)}</p>
    </HoverCardContent>
  );
}

export function ConversationMinimap({ history }: { history: ConversationHistoryItem[] }) {
  const runs = useMemo(() => history.filter(isConversationRun).flatMap(transcriptTurns), [history]);
  const { scrollRef } = useStickToBottomContext();
  const card = useRef<PreviewCard.Root.Actions>(null);
  const [visible, setVisible] = useState(false);

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const measure = () => setVisible(viewport.clientWidth >= MIN_CONVERSATION_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [scrollRef]);

  if (!visible || runs.length < 2) return null;
  return (
    <HoverCard actionsRef={card}>
      {({ payload }) => (
        <>
          <TurnMarkers runs={runs} card={card} />
          {typeof payload === "number" && runs[payload] && (
            <TurnPreview run={runs[payload]} index={payload} />
          )}
        </>
      )}
    </HoverCard>
  );
}

// Turn starts are in document order. Only measure the candidates near the reading position.
function currentTurn(starts: NodeListOf<HTMLElement>, top: number) {
  let first = 0;
  let end = starts.length;
  while (first + 1 < end) {
    const middle = Math.floor((first + end) / 2);
    if (starts[middle].getBoundingClientRect().top <= top) first = middle;
    else end = middle;
  }
  return first;
}

// Incoming response chunks update the preview without rebuilding the list of markers.
const TurnMarkers = memo(function TurnMarkers({ runs, card }: MinimapProps & {
  card: RefObject<PreviewCard.Root.Actions | null>;
}) {
  const { scrollRef, contentRef, state, stopScroll, scrollToBottom } = useStickToBottomContext();
  const nav = useRef<HTMLElement>(null);
  const starts = useRef<NodeListOf<HTMLElement> | null>(null);
  const selectedAtBottom = useRef<number | null>(null);
  const [active, setActive] = useState(runs.length - 1);

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    const turns = content.querySelectorAll<HTMLElement>(":scope > [data-turn-start]");
    starts.current = turns;

    selectedAtBottom.current = null;
    const sync = () => {
      if (state.targetScrollTop - state.scrollTop <= 1) {
        setActive(selectedAtBottom.current ?? turns.length - 1);
        return;
      }
      selectedAtBottom.current = null;
      const top = viewport.getBoundingClientRect().top + TURN_INSET * 2;
      setActive(currentTurn(turns, top));
    };

    sync();
    viewport.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(viewport);
    observer.observe(content);
    return () => {
      viewport.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [runs, scrollRef, contentRef, state]);

  useLayoutEffect(() => {
    const list = nav.current;
    const marker = list?.querySelector<HTMLElement>("[aria-current]");
    if (!list || !marker) return;
    const reveal = () => {
      const top = marker.offsetTop;
      if (top < list.scrollTop || top + marker.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = top - list.clientHeight / 2;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active, runs]);

  function jump(index: number) {
    card.current?.close();
    const viewport = scrollRef.current;
    const turn = starts.current?.[index];
    if (!viewport || !turn) return;
    const top = turn.getBoundingClientRect().top - viewport.getBoundingClientRect().top + state.scrollTop;
    const target = index === 0 ? 0 : top - TURN_INSET;
    // Several short turns can share the same clamped scroll position at the end.
    const atEnd = target >= state.targetScrollTop;
    selectedAtBottom.current = atEnd ? index : null;
    if (index === runs.length - 1 && atEnd) {
      void scrollToBottom("instant");
    } else {
      stopScroll();
      state.scrollTop = target;
    }
    setActive(index);
  }

  function moveFocus(event: KeyboardEvent<HTMLElement>) {
    const button = event.target as HTMLElement;
    const next = event.key === "ArrowUp" ? button.previousElementSibling
      : event.key === "ArrowDown" ? button.nextElementSibling
      : event.key === "Home" ? event.currentTarget.firstElementChild
      : event.key === "End" ? event.currentTarget.lastElementChild : null;
    if (next instanceof HTMLElement) {
      event.preventDefault();
      next.focus();
    }
  }

  const markers = runs.map(({ id, prompt }, index) => {
    const label = `第 ${index + 1} 轮对话`;
    const preview = prompt.length > 120 ? `${prompt.slice(0, 120)}…` : prompt;
    return (
      <HoverCardTrigger
        key={id + "-" + index}
        render={<button type="button" />}
        payload={index}
        delay={40}
        closeDelay={80}
        aria-label={preview ? `${label}，${preview}` : label}
        aria-current={index === active ? "location" : undefined}
        tabIndex={index === active ? 0 : -1}
        onClick={() => jump(index)}
        className="flex h-2.5 w-full items-center pl-4 text-foreground/20 outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring aria-[current=location]:text-muted-foreground data-popup-open:text-foreground!"
      >
        <span aria-hidden className="h-0.5 w-1.5 bg-current" />
      </HoverCardTrigger>
    );
  });

  return (
    <nav
      ref={nav}
      aria-label="对话轮次导航"
      onKeyDown={moveFocus}
      className="conversation-minimap absolute top-1/2 left-0 z-10 max-h-full w-12 -translate-y-1/2 overflow-y-auto overscroll-contain py-4 [scrollbar-width:none]"
    >
      {markers}
    </nav>
  );
}, (prev, next) => prev.card === next.card &&
  prev.runs.length === next.runs.length &&
  prev.runs.every(({ id, prompt }, i) => id === next.runs[i].id && prompt === next.runs[i].prompt));
