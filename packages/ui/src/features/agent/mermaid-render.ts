import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { Theme } from "@/stores/shell-store";
import { diagramConfig, palettes } from "./mermaid-theme";

const FRAME_INTERVAL = 150;
const CACHE_LIMIT = 16;
type Frame = { image: HTMLImageElement; theme: Theme };
const frames = new Map<string, Frame>();
const pending = new Map<string, Promise<Frame>>();
let renderQueue = Promise.resolve();
let nextRenderId = 0;

export async function renderMermaidFrame(code: string, theme: Theme): Promise<Frame> {
  // Mermaid's config is global. Keep initialization and rendering together
  // when several diagrams request different themes at the same time.
  const render = renderQueue.then(async () => {
    const { mermaid } = await import("@streamdown/mermaid");
    const renderer = mermaid.getMermaid(diagramConfig(theme));
    try {
      return await renderer.render(`omnibuddy-mermaid-${++nextRenderId}`, code);
    } finally {
      renderer.initialize({});
    }
  });
  renderQueue = render.then(() => undefined, () => undefined);
  const { svg } = await render;
  const root = new DOMParser().parseFromString(svg, "text/html").querySelector("svg");
  if (!root) throw new Error("Missing Mermaid SVG");
  root.style.backgroundColor = palettes[theme].background;
  const { width, height } = root.viewBox.baseVal;
  if (width > 0 && height > 0) {
    root.setAttribute("width", String(width));
    root.setAttribute("height", String(height));
    root.style.removeProperty("max-width");
  }
  const image = new Image();
  const xml = new XMLSerializer().serializeToString(root);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  await image.decode();
  return { image, theme };
}

// Streaming, static Markdown and the final answer can mount separate instances.
function renderFrame(key: string, code: string, theme: Theme) {
  const cached = frames.get(key);
  if (cached) return Promise.resolve(cached);
  const active = pending.get(key);
  if (active) return active;

  const task = renderMermaidFrame(code, theme).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

type Preview = {
  attempted?: string;
  frame?: Frame;
  failed?: boolean;
  busy?: boolean;
};

export function useMermaidPreview(code: string, incomplete: boolean, theme: Theme) {
  const key = `${theme}:${code}`;
  const [preview, setPreview] = useState<Preview>(() => {
    const frame = frames.get(key);
    return frame ? { attempted: key, frame } : {};
  });
  const lastStart = useRef(-Infinity);

  // Promote the last good preview when the fence closes, even if the source
  // stayed identical. Intermediate frames must not evict other conversations.
  useLayoutEffect(() => {
    if (incomplete || preview.failed || preview.attempted !== key || !preview.frame) return;
    frames.delete(key);
    frames.set(key, preview.frame);
    if (frames.size > CACHE_LIMIT) frames.delete(frames.keys().next().value!);
  }, [incomplete, key, preview.attempted, preview.failed, preview.frame]);

  const finishDraw = useEffectEvent((source: string, frame?: Frame) => {
    // A partial result is useful only while the same diagram is still growing.
    if (source !== key && !(incomplete && key.startsWith(source.trimEnd()))) {
      setPreview((previous) => ({ ...previous, busy: false }));
      return;
    }
    setPreview((previous) => ({ attempted: source, frame: frame ?? previous.frame, failed: !frame }));
  });

  const drawLatest = useEffectEvent(async () => {
    lastStart.current = performance.now();
    setPreview((previous) => ({ ...previous, busy: true }));
    try {
      finishDraw(key, await renderFrame(key, code, theme));
    } catch {
      finishDraw(key);
    }
  });

  // A stream of tokens must not reset the timer. When a draw finishes, schedule
  // just the newest pending source, flushing immediately when the fence closes.
  const needsFrame = !!code.trim() && !preview.busy && preview.attempted !== key;
  useEffect(() => {
    if (!needsFrame) return;
    const delay = incomplete ? Math.max(0, lastStart.current + FRAME_INTERVAL - performance.now()) : 0;
    const timer = window.setTimeout(drawLatest, delay);
    return () => window.clearTimeout(timer);
  }, [needsFrame, incomplete]);

  const failed = !incomplete && (!code.trim() || (preview.attempted === key && !!preview.failed));
  return { frame: failed ? undefined : preview.frame, failed };
}
