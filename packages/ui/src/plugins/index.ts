import type { AgentToolSettings } from "@omnibuddy/contracts";
import { createContext } from "react";
import type { CustomRenderer } from "streamdown";
import { streamdownPlugins } from "@/components/ai-elements/message";
import { ResponseMermaid } from "@/features/agent/response-mermaid";
import { ResponseECharts } from "./echarts/renderer";

// Optional model instructions live in packages/agent-pi/plugins/<language>/prompt.md.
export const diagramPlugins = [
  {
    language: "echarts", component: ResponseECharts, name: "ECharts",
    description: "在回复中生成并展示柱状图、折线图等数据图表。",
  },
  {
    language: "mermaid", component: ResponseMermaid, name: "Mermaid",
    description: "在回复中生成并展示流程图、时序图等示意图。",
  },
] satisfies (CustomRenderer & { language: string; name: string; description: string })[];

export function markdownPlugins(enabled?: AgentToolSettings["plugins"]) {
  const renderers = diagramPlugins.filter(({ language }) => enabled?.[language] !== false);
  // Streamdown also has a built-in Mermaid fallback when no custom renderer matches.
  const standard = enabled?.mermaid === false ? { ...streamdownPlugins, mermaid: undefined } : streamdownPlugins;
  return { standard, response: { ...standard, renderers } };
}

export const MarkdownPluginsContext = createContext(markdownPlugins());
