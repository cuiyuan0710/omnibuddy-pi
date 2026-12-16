import type { LegendComponentOption } from "echarts";
import { registerPostUpdate, type ComponentModel, type ECharts, type Model } from "echarts/core";

export type LegendItem = {
  name: string;
  label: string;
  color: string;
  selected: boolean;
  disabled: boolean;
};
export type LegendSelection = { selected: Record<string, boolean> }[];

// The extension hook exposes resolved names and visuals, including those from datasets.
type ChartModel = ComponentModel["ecModel"];
type LegendModel = ComponentModel<LegendComponentOption> & {
  getData(): Model<{ name: string }>[];
  isSelected(name: string): boolean;
};
const models = new WeakMap<ReturnType<ECharts["getZr"]>, ChartModel>();
registerPostUpdate((model, api) => models.set(api.getZr(), model));

function legendColor(model: ChartModel, name: string) {
  const series = model.getSeriesByName(name)[0];
  if (series) {
    const data = series.getData();
    return data.getVisual("legendLineStyle")?.stroke ?? data.getVisual("style")?.[series.visualDrawType] ?? "currentColor";
  }
  // Pie slices, radar items and graph categories have their own visual provider.
  for (const source of model.getSeries()) {
    const provider = source.legendVisualProvider;
    if (!provider?.containName(name)) continue;
    const index = provider.indexOfName(name);
    return index < 0 ? "currentColor" : provider.getItemVisual(index, "style")?.fill ?? "currentColor";
  }
}

export function createLegend(chart: ECharts, options: LegendComponentOption[]) {
  const model = models.get(chart.getZr())!;
  const legends = options.map((_, index) => model.getComponent("legend", index) as LegendModel);
  let current: LegendSelection | undefined;

  return {
    toggle(name: string) {
      chart.dispatchAction({ type: "legendToggleSelect", name });
      current = legends.map((legend) => ({ selected: { ...legend.option.selected } }));
      return current;
    },
    sync(selection?: LegendSelection) {
      // Only the other panel needs the selection replayed when switching to/from fullscreen.
      if (selection && selection !== current) chart.setOption({ legend: selection });
      current = selection;
      const items = new Map<string, LegendItem>();
      legends.forEach((legend, index) => {
        const { show, formatter, selectedMode } = options[index];
        if (show === false) return;
        for (const entry of legend.getData()) {
          const name = String(entry.get("name") ?? "");
          if (!name || name === "\n" || items.has(name)) continue;
          const color = legendColor(model, name);
          if (color == null) continue;
          items.set(name, {
            name,
            label: typeof formatter === "string" && formatter ? formatter.replace("{name}", () => name) : name,
            color: typeof color === "string" ? color : color.colorStops?.[0]?.color ?? "currentColor",
            selected: legend.isSelected(name),
            disabled: selectedMode === false,
          });
        }
      });
      return [...items.values()];
    },
  };
}
