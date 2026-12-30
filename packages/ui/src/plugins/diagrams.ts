// Settings only needs the descriptions, not the Markdown renderers.
// Optional model instructions live in packages/agent-pi/plugins/<language>/prompt.md.
export const diagramPlugins = [
  {
    language: "echarts", name: "ECharts",
    description: "在回复中生成并展示柱状图、折线图等数据图表。",
  },
  {
    language: "mermaid", name: "Mermaid",
    description: "在回复中生成并展示流程图、时序图等示意图。",
  },
] as const;
