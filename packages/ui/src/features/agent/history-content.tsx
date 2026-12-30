import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { Skeleton } from "@/components/ui/skeleton";

const SKELETON_DELAY = 200;
const MAX_WAIT = 800;
const InitialContentContext = createContext<(() => () => void) | null>(null);
export const FoldScrollContext = createContext<(panel: Element) => void>(() => {});

export function useInitialContent(pending: boolean) {
  const register = useContext(InitialContentContext);
  useLayoutEffect(() => {
    if (pending && register) return register();
  }, [pending, register]);
}

export function HistorySkeleton() {
  return (
    <div role="status" aria-label="正在加载对话" className="absolute inset-0 flex items-start justify-center overflow-hidden px-4 pt-5">
      <div className="flex w-full max-w-4xl flex-col gap-3">
        <Skeleton className="corner-squircle mb-3 h-11 w-1/3 animate-none self-end rounded-4xl rounded-br-none" />
        <Skeleton className="h-3 w-5/6 animate-none" />
        <Skeleton className="h-3 w-2/3 animate-none" />
        <Skeleton className="h-3 w-2/5 animate-none" />
      </div>
    </div>
  );
}

/** Measure the initial history at its real width before revealing it at the bottom. */
export function HistoryContent({ hasRuns, live, minimap, children }: {
  hasRuns: boolean;
  live: boolean;
  minimap: ReactNode;
  children: ReactNode;
}) {
  const { state, scrollRef, contentRef, stopScroll } = useStickToBottomContext();
  const [revealed, setRevealed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [skeleton, setSkeleton] = useState(false);
  const pending = useRef(0);
  const savedPosition = useRef<number | "bottom" | null>(null);

  // Keep the scroll subscription here so crossing the bottom threshold
  // doesn't re-render every fold in the transcript.
  const onFoldOpen = useCallback((panel: Element) => {
    const viewport = scrollRef.current;
    const content = contentRef.current;
    if (!state.isAtBottom || !viewport || !content) return;

    // Include the part still hidden by the height transition. Keep following
    // streamed output if the expanded conversation still fits.
    const growth = panel.scrollHeight - panel.clientHeight;
    if (content.offsetHeight + growth > viewport.clientHeight) stopScroll();
  }, [state, scrollRef, contentRef, stopScroll]);

  // Wait for visible diagrams and formulas before measuring the first scroll position.
  const register = useCallback(() => {
    pending.current++;
    setWaiting(true);
    return () => {
      if (--pending.current === 0) setWaiting(false);
    };
  }, []);

  const preparing = hasRuns && !live && !revealed;
  useLayoutEffect(() => {
    if (!hasRuns || revealed || (!live && pending.current > 0)) return;
    if (!live && state.isAtBottom) state.scrollTop = state.targetScrollTop;
    setRevealed(true);
  }, [hasRuns, live, revealed, waiting, state]);

  // Activity reconnects layout effects before paint. Restore the outer viewport
  // here so the next animation frame never has to correct a visible first frame.
  useLayoutEffect(() => {
    if (!revealed) return;
    const position = savedPosition.current;
    if (position !== null) {
      state.scrollTop = position === "bottom" ? state.targetScrollTop : position;
    }
    return () => {
      // Moving the cached DOM can reset scrollTop before Activity hides it.
      savedPosition.current = state.isAtBottom ? "bottom" : (state.lastScrollTop ?? state.scrollTop);
    };
  }, [revealed, state]);

  useEffect(() => {
    if (!preparing || !waiting) return;
    const delay = window.setTimeout(() => setSkeleton(true), SKELETON_DELAY);
    const limit = window.setTimeout(() => {
      if (state.isAtBottom) state.scrollTop = state.targetScrollTop;
      setRevealed(true);
    }, MAX_WAIT);
    return () => {
      window.clearTimeout(delay);
      window.clearTimeout(limit);
    };
  }, [preparing, waiting, state]);

  return (
    <InitialContentContext value={preparing ? register : null}>
      <div className="relative size-full overflow-hidden">
        <div className={preparing ? "invisible size-full" : "size-full"}>
          <FoldScrollContext value={onFoldOpen}>{children}</FoldScrollContext>
        </div>
        {preparing && skeleton && <HistorySkeleton />}
      </div>
      {/* Center against the full workspace, including the composer. */}
      {!preparing && minimap}
    </InitialContentContext>
  );
}
