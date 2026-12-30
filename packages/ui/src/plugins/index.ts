import type { AgentToolSettings } from "@omnibuddy/contracts";
import { createContext } from "react";
import type { CustomRenderer } from "streamdown";
import { streamdownPlugins } from "@/components/ai-elements/message";
import { ResponseMermaid } from "@/features/agent/response-mermaid";
import { ResponseECharts } from "./echarts/renderer";
import { diagramPlugins } from "./diagrams";

const components = { echarts: ResponseECharts, mermaid: ResponseMermaid };
const diagrams = diagramPlugins.map(({ language }) => ({
  language, component: components[language],
})) satisfies CustomRenderer[];

export function markdownPlugins(enabled?: AgentToolSettings["plugins"]) {
  // Only our renderer loads Mermaid. Disabled diagrams stay ordinary code blocks.
  const renderers = diagrams.filter(({ language }) => enabled?.[language] !== false);
  return { ...streamdownPlugins, renderers };
}

export const MarkdownPluginsContext = createContext(markdownPlugins());
