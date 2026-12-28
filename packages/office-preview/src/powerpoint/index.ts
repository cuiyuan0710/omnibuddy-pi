import {
  buildPresentation, parseZipLazyMedia, RECOMMENDED_ZIP_LIMITS, renderSlide,
  type SlideRendererOptions,
} from "@aiden0z/pptx-renderer/browser";
import { restrictDocumentLinks, stripLinkTargets } from "../shared/document-links";

type Chart = NonNullable<SlideRendererOptions["chartInstances"]> extends Set<infer T> ? T : never;

// The renderer creates charts asynchronously. Keep chart data out of HTML
// tooltip formatters, including when a hidden tab becomes visible later.
class ReadOnlyCharts extends Set<Chart> {
  override add(chart: Chart) {
    chart.getDom().inert = true;
    return super.add(chart);
  }
}

export async function openPresentation(data: ArrayBuffer, signal: AbortSignal) {
  const parts = await parseZipLazyMedia(data, RECOMMENDED_ZIP_LIMITS);
  signal.throwIfAborted();
  const deck = buildPresentation(parts, { lazySlides: true });
  const { width, height, slides } = deck;
  if (!slides.length) throw new Error("演示文稿中没有幻灯片");
  if (!(width > 0 && height > 0 && Number.isFinite(width + height))) throw new Error("幻灯片尺寸无效");

  function mountSlide(container: HTMLElement, page: number, actions?: {
    navigate: (page: number) => void;
    onError: (error: unknown) => void;
  }) {
    const handle = renderSlide(deck, slides[page - 1], {
      externalMedia: "block",
      chartInstances: new ReadOnlyCharts(),
      onNavigate({ slideIndex }) {
        if (slideIndex !== undefined && slides[slideIndex]) actions?.navigate(slideIndex + 1);
      },
    });
    const slide = handle.element;
    slide.style.overflow = "clip";
    restrictDocumentLinks(slide);
    container.append(slide);
    void handle.ready.then(() => {
      if (slide.parentElement === container) stripLinkTargets(slide);
    }).catch((reason) => {
      if (slide.parentElement === container) actions?.onError(reason);
    });
    return () => {
      slide.remove();
      handle.dispose();
    };
  }

  function mountThumbnail(container: HTMLElement, page: number) {
    let unmount: (() => void) | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        unmount?.();
        unmount = undefined;
      } else if (!unmount) {
        try {
          unmount = mountSlide(container, page);
        } catch {
          // A broken thumbnail must not prevent navigation to other slides.
          observer.disconnect();
        }
      }
    }, { rootMargin: "120px 0px" });
    observer.observe(container);
    return () => {
      observer.disconnect();
      observer.takeRecords();
      unmount?.();
    };
  }

  return {
    kind: "powerpoint" as const,
    naturalWidth: width,
    naturalHeight: height,
    pageCount: slides.length,
    mountSlide,
    mountThumbnail,
  };
}

export type Presentation = Awaited<ReturnType<typeof openPresentation>>;
