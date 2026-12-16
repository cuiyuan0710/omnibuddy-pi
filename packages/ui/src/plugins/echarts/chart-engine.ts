import type { EChartsOption } from "echarts";
import {
  BarChart, BoxplotChart, CandlestickChart, ChordChart, EffectScatterChart, FunnelChart,
  GaugeChart, GraphChart, HeatmapChart, LineChart, LinesChart, ParallelChart, PictorialBarChart,
  PieChart, RadarChart, SankeyChart, ScatterChart, SunburstChart, ThemeRiverChart, TreeChart, TreemapChart,
} from "echarts/charts";
import {
  CalendarComponent, DatasetComponent, DataZoomComponent, GridComponent, LegendComponent,
  MarkAreaComponent, MarkLineComponent, MarkPointComponent, MatrixComponent, PolarComponent,
  SingleAxisComponent, TitleComponent, TooltipComponent, TransformComponent, VisualMapComponent,
} from "echarts/components";
import { init, use } from "echarts/core";
import { AxisBreak, LabelLayout, LegacyGridContainLabel, ScatterJitter } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import type { Theme } from "@/stores/shell-store";
import { applyChartLayout, components } from "./layout";
import { createLegend } from "./legend";
import { applyChartTheme } from "./theme";

// These series default to x/y axes unless the option selects another coordinate system.
const cartesianCharts = {
  bar: BarChart,
  boxplot: BoxplotChart,
  candlestick: CandlestickChart,
  effectScatter: EffectScatterChart,
  heatmap: HeatmapChart,
  line: LineChart,
  pictorialBar: PictorialBarChart,
  scatter: ScatterChart,
};
const charts = {
  ...cartesianCharts,
  chord: ChordChart,
  funnel: FunnelChart,
  gauge: GaugeChart,
  graph: GraphChart,
  lines: LinesChart,
  parallel: ParallelChart,
  pie: PieChart,
  radar: RadarChart,
  sankey: SankeyChart,
  sunburst: SunburstChart,
  themeRiver: ThemeRiverChart,
  tree: TreeChart,
  treemap: TreemapChart,
};

use([
  ...Object.values(charts), CanvasRenderer,
  GridComponent, PolarComponent, SingleAxisComponent, CalendarComponent, MatrixComponent,
  DatasetComponent, TransformComponent, VisualMapComponent, DataZoomComponent,
  TitleComponent, LegendComponent, TooltipComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent,
  LabelLayout, LegacyGridContainLabel, AxisBreak, ScatterJitter,
]);

// Secondary options could override the tooltip mode or load external resources.
const blockedKeys = new Set([
  "__proto__", "constructor", "prototype", "baseOption", "media", "options",
  "link", "sublink", "image", "graphic", "toolbox", "valueFormatter",
]);

export function parseChartOption(code: string): EChartsOption {
  const option: EChartsOption = JSON.parse(code, (key, value: unknown) => {
    if (blockedKeys.has(key) || (typeof value === "string" && /^(?:empty)?image:\/\//i.test(value))) {
      throw new Error("Unsupported ECharts option");
    }
    return key === "animation" ? false : value;
  });
  const series = components(option?.series);
  if (!series.length) throw new Error("Missing chart series");
  for (const item of series) {
    if (!item?.type || !Object.hasOwn(charts, item.type)) throw new Error("Unsupported chart series");
    const data = "data" in item ? item.data : "nodes" in item ? item.nodes : undefined;
    if (!option.dataset && !(Array.isArray(data) && data.length)) throw new Error("Missing chart data");

    const coords = "coordinateSystem" in item ? item.coordinateSystem : undefined;
    if (coords === "geo" || (item.type === "lines" && !coords)) throw new Error("Unsupported chart coordinates");
    const needsAxes = coords ? coords === "cartesian2d" : Object.hasOwn(cartesianCharts, item.type);
    if (needsAxes && (!option.xAxis || !option.yAxis)) throw new Error("Missing chart axes");

    // These effects run independently of the global animation setting.
    if (item.type === "effectScatter") item.showEffectOn = "emphasis";
    if (item.type === "lines" && item.effect) item.effect.show = false;
    if (item.type === "graph" && item.layout === "force") {
      item.force = { ...item.force, layoutAnimation: false };
    }
  }
  return {
    ...option,
    animation: false,
    tooltip: { ...option.tooltip, renderMode: "richText", confine: true },
  };
}

export function createChart(container: HTMLElement, code: string, theme: Theme) {
  const option = parseChartOption(code);
  const ariaLabel = components(option.title)
    .filter((item) => item.show !== false)
    .flatMap(({ text, subtext }) => [text, subtext])
    .filter(Boolean)
    .join(" ");
  const legends = components(option.legend);
  const chart = init(container, theme === "dark" ? "dark" : "default", { renderer: "canvas" });
  try {
    const inlineMaxHeight = applyChartLayout(option, chart.getHeight());
    const colors = applyChartTheme(option, theme);
    option.textStyle = { ...option.textStyle, fontFamily: getComputedStyle(container).fontFamily };
    // Keep ECharts' selection and filtering, but render the controls below the canvas.
    chart.setOption({ ...option, legend: legends.map((item) => ({ ...item, show: false })) });
    return { chart, colors, ariaLabel, inlineMaxHeight, legend: createLegend(chart, legends) };
  } catch (error) {
    chart.dispose();
    throw error;
  }
}

export type ChartView = ReturnType<typeof createChart>;
