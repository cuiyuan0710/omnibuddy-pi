import type { EChartsOption, SliderDataZoomComponentOption, TitleComponentOption } from "echarts";
import { format, graphic, number, util } from "echarts/core";

export function components<T>(value: T | T[] | undefined): T[] {
  return value == null ? [] : Array.isArray(value) ? value : [value];
}

function dataLength(option: EChartsOption) {
  // Count positions along the axis, not the sum of every stacked series.
  const series = components(option.series).map((item) =>
    "data" in item && Array.isArray(item.data) ? item.data.length : 0,
  );
  const datasets = components(option.dataset).map(({ source, seriesLayoutBy }) => {
    if (!source) return 0;
    if (Array.isArray(source) && seriesLayoutBy !== "row") return source.length;
    const first = Object.values(source)[0];
    return Array.isArray(first) ? first.length : 0;
  });
  return Math.max(0, ...series, ...datasets);
}

function addZoom(option: EChartsOption, vertical: boolean, count: number) {
  if (option.dataZoom != null || count <= (vertical ? 12 : 24)) return;

  // Keep the full range initially. Only the slider handles zoom, so wheel events scroll the chat.
  option.dataZoom = vertical
    ? { type: "slider", yAxisIndex: 0, orient: "vertical", width: 20, right: 18 }
    : { type: "slider", xAxisIndex: 0, height: 22, bottom: 18 };
}

function textHeight(text: string | undefined, style: TitleComponentOption["textStyle"]) {
  if (!text) return 0;
  const { fontSize, lineHeight, width, overflow } = style ?? {};
  return new graphic.Text({ style: { text, fontSize, lineHeight, width, overflow } }).getBoundingRect().height;
}

// ECharts positions the title and the plot independently. Only reserve space for top titles.
function layoutTitles(option: EChartsOption, height: number) {
  let bottom = 0;
  for (const title of components(option.title)) {
    if (title.show === false || (!title.text && !title.subtext) || title.coordinateSystem || title.bottom != null) continue;
    title.top ??= 12;
    const top = number.parsePercent(title.top, height);
    if (!Number.isFinite(top) || top >= height / 2) continue;
    title.padding ??= 0;
    title.itemGap ??= 4;
    (title.textStyle ??= {}).fontSize ??= 16;
    (title.subtextStyle ??= {}).fontSize ??= 12;
    const [before, , after] = format.normalizeCssArray(title.padding);
    const main = textHeight(title.text, title.textStyle);
    const sub = textHeight(title.subtext, title.subtextStyle);
    bottom = Math.max(bottom, top + before + main + (sub ? title.itemGap + sub : 0) + after);
  }
  return bottom;
}

export function applyChartLayout(option: EChartsOption, height: number) {
  const header = layoutTitles(option, height);
  const series = components(option.series);
  if (header) {
    for (const item of series) {
      if (item.type === "pie" || item.type === "chord" || item.type === "graph" || item.type === "sankey"
        || item.type === "tree" || item.type === "treemap" || item.type === "funnel") {
        item.top ??= header + 8;
      }
    }
  }

  // Leave dashboards with individually positioned grids and axes to their author.
  const xAxes = components(option.xAxis);
  const axes = components(option.yAxis);
  if (xAxes.length !== 1 || !axes.length || components(option.grid).length > 1) return;
  const grid = components(option.grid ??= {})[0];
  if (!grid || grid.height != null || grid.coordinateSystem) return;

  for (const axis of axes.slice(1)) {
    if (!axis.type || axis.type === "value") {
      util.merge(axis, { alignTicks: true, splitLine: { show: false } });
    }
  }
  const [x] = xAxes;
  const [y] = axes;
  const hasCategoryRows = (y.type === "category" || "data" in y) && x.type !== "category" && !("data" in x);
  const axis = hasCategoryRows ? y : x;
  const count = ("data" in axis && axis.data?.length) || dataLength(option);
  addZoom(option, hasCategoryRows, count);
  const sliders = components(option.dataZoom).filter((zoom): zoom is SliderDataZoomComponentOption =>
    zoom.type !== "inside" && !("show" in zoom && zoom.show === false),
  );
  const vertical = (zoom: SliderDataZoomComponentOption) =>
    zoom.orient === "vertical" || (zoom.orient == null && zoom.yAxisIndex != null);
  const bottomZoom = sliders.find((zoom) => !vertical(zoom) && zoom.top == null);
  const sideZoom = sliders.find((zoom) => vertical(zoom) && zoom.left == null);
  const px = (size: string | number) => number.parsePercent(size, height) || 0;
  // Leave space below the axis labels even on charts without a legend.
  const footer = bottomZoom ? px(bottomZoom.bottom ?? 15) + px(bottomZoom.height ?? 30) + 14 : 20;
  const right = sideZoom ? 48 : 12;
  const bottom = footer + (grid.containLabel ? 4 : 24);
  const compactBar = hasCategoryRows && axes.length === 1 && count > 0
    && series.every((item) => item.type === "bar" || item.type === "pictorialBar");
  const gap = axes.some((axis) => axis.name) ? 36 : (compactBar || header ? 16 : 28);
  const top = header + gap;
  if (grid.top == null || (header && px(grid.top) < top)) grid.top = top;

  // Only the legend is external. Avoid reserving its old slot above the plot.
  const externalLegend = components(option.legend).some((item) => item.show !== false);
  const topControl = option.visualMap != null || sliders.some((zoom) => !vertical(zoom) && zoom.top != null);
  if ((externalLegend || compactBar) && !topControl && px(grid.top) > top) grid.top = top;
  grid.bottom ??= bottom;
  grid.left ??= 52;
  grid.right ??= right + (axes.length > 1 ? 42 : 12);
  if (grid.containLabel) {
    // Legacy containLabel skips the ECharts 6 outerBounds pass.
    if (px(grid.bottom) < footer) grid.bottom = footer;
  } else {
    grid.outerBounds ??= { top: header + 12, bottom: footer, left: 12, right };
  }

  // A stack occupies one band per category, regardless of how many series it contains.
  if (compactBar) {
    const groups = new Set(series.map((item, index) => ("stack" in item && item.stack) || index));
    const rowHeight = Math.max(64, groups.size * 24 + 12);
    grid.bottom = Math.min(px(grid.bottom), bottom);
    return px(grid.top) + rowHeight * count + bottom;
  }
}
