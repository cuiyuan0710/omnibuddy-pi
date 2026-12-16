import type { EChartsOption } from "echarts";
import { util } from "echarts/core";
import type { Theme } from "@/stores/shell-store";
import { components } from "./layout";

const palettes = {
  dark: {
    background: "#202329", text: "#EDF0F6", muted: "#B8C0CE", grid: "#373D47",
    label: "rgba(29, 33, 40, 0.92)",
    colors: ["#5488EB", "#299D8D", "#FFD166", "#BA9AF8", "#FA8B82", "#56C5E5", "#E894C7", "#AECF75"],
  },
  light: {
    background: "#FFFFFF", text: "#202936", muted: "#536174", grid: "#E5E9F0",
    label: "rgba(255, 255, 255, 0.94)",
    colors: ["#3869CC", "#148573", "#B45309", "#8253C8", "#D64E59", "#1683A5", "#BE508F", "#638A25"],
  },
};

// Layer chat defaults over the built-in theme, retaining its styles for specialized charts.
// ECharts merge fills missing fields without overwriting explicit series styles.
export function applyChartTheme(option: EChartsOption, theme: Theme) {
  const { background, text, muted, grid, label, colors } = palettes[theme];
  const valueLabel = {
    color: text, fontSize: 12, textBorderWidth: 0,
    backgroundColor: label, padding: [3, 5], borderRadius: 4,
  };
  option.backgroundColor ??= background;
  option.color ??= colors;
  util.merge(option.tooltip, {
    backgroundColor: background, borderColor: grid, textStyle: { color: text, fontSize: 13 },
  });
  for (const title of components(option.title)) {
    util.merge(title, {
      textStyle: { color: text, fontWeight: 600 },
      subtextStyle: { color: muted },
    });
  }
  for (const axis of [...components(option.xAxis), ...components(option.yAxis)]) {
    util.merge(axis, {
      axisLabel: { color: muted, fontSize: 12, hideOverlap: true },
      nameTextStyle: { color: muted }, splitLine: { lineStyle: { color: grid } },
    });
  }
  for (const zoom of components(option.dataZoom)) {
    if (zoom.type === "inside") continue;
    util.merge(zoom, {
      borderRadius: 4, borderColor: theme === "dark" ? "#495363" : "#CFD8E6",
      fillerColor: theme === "dark" ? "rgba(84,136,235,0.26)" : "rgba(56,105,204,0.15)",
      handleStyle: { color: "#F5F8FF", borderColor: colors[0] },
      moveHandleStyle: { color: colors[0], opacity: 0.8 },
      selectedDataBackground: { lineStyle: { color: colors[0] } },
    });
  }
  for (const series of components(option.series)) {
    if (series.type === "bar") util.merge(series, { barMaxWidth: 54 });
    if (series.type === "line") {
      util.merge(series, {
        symbol: "circle", symbolSize: 7, lineStyle: { width: 3 },
        itemStyle: { borderWidth: 1.5, borderColor: background }, label: valueLabel,
      });
    }
    if (series.type === "bar" || series.type === "line" || series.type === "scatter") {
      util.merge(series, { labelLayout: { hideOverlap: true } });
    }
    if ("markLine" in series && series.markLine) {
      util.merge(series.markLine, {
        lineStyle: { color: muted, type: "dashed" },
        label: { ...valueLabel, position: "insideStartTop", formatter: "{b} {c}" },
      });
    }
  }
  return { background: typeof option.backgroundColor === "string" ? option.backgroundColor : background, muted };
}
