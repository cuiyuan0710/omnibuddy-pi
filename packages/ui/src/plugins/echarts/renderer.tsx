import { Download } from "lucide-react";
import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CodeBlockDownloadButton, type CustomRendererProps } from "streamdown";
import { useInitialContent } from "@/features/agent/history-content";
import { blockAction } from "@/features/agent/response-block-styles";
import { ResolvedThemeContext } from "@/hooks/use-theme";
import { cn } from "@/lib/utils";
import { DiagramDialog, DiagramPanel, type DiagramView } from "../diagram-panel";
import type { ChartView } from "./chart-engine";
import { chartPng } from "./export";
import type { LegendItem, LegendSelection } from "./legend";

function downloadChart(chart: ChartView, items: LegendItem[]) {
  try {
    const link = document.createElement("a");
    link.download = "chart.png";
    link.href = chartPng(chart, items);
    link.click();
  } catch {
    toast.error("图表下载失败");
  }
}

type PanelProps = DiagramView & {
  code: string;
  selection?: LegendSelection;
  onSelectionChange: (selection: LegendSelection) => void;
};

function EChartsPanel({ code, selection, onSelectionChange, ...view }: PanelProps) {
  const theme = useContext(ResolvedThemeContext);
  const container = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<ChartView | null>();
  const [items, setItems] = useState<LegendItem[]>([]);
  const failed = chart === null;
  useInitialContent(!view.source && chart === undefined);

  useEffect(() => {
    const node = container.current!;
    setChart(undefined);
    let disposed = false;
    let instance: ChartView | undefined;
    let observer: ResizeObserver | undefined;
    import("./chart-engine").then(({ createChart }) => {
      if (disposed) return;
      // A collapsed response or the code view may initially have no size.
      observer = new ResizeObserver(() => {
        if (disposed || !node.clientWidth || !node.clientHeight) return;
        try {
          if (instance) instance.chart.resize();
          else {
            instance = createChart(node, code, theme);
            setChart(instance);
          }
        } catch {
          observer?.disconnect();
          instance?.chart.dispose();
          instance = undefined;
          setChart(null);
        }
      });
      observer.observe(node);
    }).catch(() => {
      if (!disposed) setChart(null);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      instance?.chart.dispose();
    };
  }, [code, theme]);

  useLayoutEffect(() => {
    if (chart) setItems(chart.legend.sync(selection));
  }, [chart, selection]);

  function toggleLegend(name: string) {
    try {
      if (chart) onSelectionChange(chart.legend.toggle(name));
    } catch {
      toast.error("图例切换失败");
    }
  }

  return (
    <DiagramPanel
      {...view}
      name="ECharts"
      language="json"
      code={code}
      failed={failed}
      download={view.source || failed ? (
        <CodeBlockDownloadButton
          className={blockAction}
          code={code}
          language="json"
          title="下载 JSON 源码"
          aria-label="下载 JSON 源码"
          onError={() => toast.error("图表源码下载失败")}
        >
          <Download />
        </CodeBlockDownloadButton>
      ) : (
        <button type="button" className={blockAction} title="下载 PNG" aria-label="下载 PNG" disabled={!chart} onClick={() => chart && downloadChart(chart, items)}>
          <Download />
        </button>
      )}
    >
      <div
        className={cn("@container relative flex min-h-0 min-w-0 flex-col", view.fullscreen && "flex-1 overflow-y-auto")}
        style={{ backgroundColor: chart?.colors.background, color: chart?.colors.muted }}
      >
        <div
          ref={container}
          className={view.fullscreen ? "min-h-56 flex-1" : "h-[clamp(15rem,calc(7rem_+_22cqw),20rem)] w-full"}
          style={view.fullscreen ? undefined : { maxHeight: chart?.inlineMaxHeight }}
          role="img"
          aria-label={chart?.ariaLabel || "ECharts 数据图表"}
        />
        {chart && items.length > 0 && (
          <div role="group" aria-label="图例" className="mx-3 mb-3 flex max-h-24 shrink-0 flex-wrap justify-center gap-x-3 gap-y-1 overflow-y-auto text-xs">
            {items.map((item) => (
              <button
                key={item.name}
                type="button"
                title={item.label}
                aria-pressed={item.selected}
                disabled={item.disabled}
                onClick={() => toggleLegend(item.name)}
                className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 enabled:hover:bg-foreground/8 focus-visible:-outline-offset-2 aria-[pressed=false]:opacity-50"
              >
                <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        )}
        {!chart && <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">正在加载图表…</div>}
      </div>
    </DiagramPanel>
  );
}

function ChartDialog({ code }: { code: string }) {
  const [selection, setSelection] = useState<LegendSelection>();
  return (
    <DiagramDialog title="ECharts 图表">
      {(view) => <EChartsPanel {...view} code={code} selection={selection} onSelectionChange={setSelection} />}
    </DiagramDialog>
  );
}

export const ResponseECharts = memo(function ResponseECharts({ code, isIncomplete }: CustomRendererProps) {
  if (isIncomplete) {
    return <div className="corner-squircle my-4 rounded-4xl border px-4 py-6 text-center text-sm text-muted-foreground">正在生成图表…</div>;
  }
  return <ChartDialog key={code} code={code} />;
});
