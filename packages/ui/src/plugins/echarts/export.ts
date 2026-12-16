import type { ChartView } from "./chart-engine";
import type { LegendItem } from "./legend";

// Export the live plot (including the current zoom) with all legend rows, even scrolled ones.
export function chartPng({ chart, colors }: ChartView, items: LegendItem[]) {
  if (!items.length) return chart.getDataURL({ type: "png", pixelRatio: 2 });

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const width = chart.getWidth();
  const family = getComputedStyle(chart.getDom()).fontFamily;
  const small = `12px ${family}`;

  ctx.font = small;
  const rows: { width: number; entries: { item: LegendItem; x: number }[] }[] = [];
  for (const item of items) {
    const size = Math.min(width - 24, 16 + ctx.measureText(item.label).width);
    let row = rows.at(-1);
    if (!row || row.width + 24 + size > width - 24) {
      row = { width: 0, entries: [] };
      rows.push(row);
    }
    if (row.width) row.width += 24;
    row.entries.push({ item, x: row.width });
    row.width += size;
  }

  const height = chart.getHeight() + rows.length * 28 + 12;
  const pixelRatio = Math.min(2, 8192 / Math.max(width, height));
  canvas.width = Math.ceil(width * pixelRatio);
  canvas.height = Math.ceil(height * pixelRatio);
  ctx.scale(pixelRatio, pixelRatio);
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "middle";
  ctx.drawImage(chart.renderToCanvas({ pixelRatio }), 0, 0, width, chart.getHeight());
  ctx.textAlign = "left";
  ctx.font = small;
  rows.forEach((row, index) => {
    const y = chart.getHeight() + 14 + index * 28;
    for (const { item, x } of row.entries) {
      const left = (width - row.width) / 2 + x;
      ctx.globalAlpha = item.selected ? 1 : 0.5;
      ctx.fillStyle = item.color === "currentColor" ? colors.muted : item.color;
      ctx.beginPath();
      ctx.arc(left + 5, y, 5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = colors.muted;
      ctx.fillText(item.label, left + 16, y, width - 40);
    }
  });
  return canvas.toDataURL();
}
