import type { MermaidConfig } from "@streamdown/mermaid";
import type { Theme } from "@/stores/shell-store";

export const palettes = {
  light: {
    background: "#FFFFFF", text: "#182132", line: "#526078",
    node: "#F5F7FA", border: "#778399", accent: "#EAF2FF", accentBorder: "#4877BD",
  },
  dark: {
    background: "#111111", text: "#F3F4F6", line: "#BEC8D6",
    node: "#252932", border: "#8591A6", accent: "#253855", accentBorder: "#8AB4F8",
  },
};

export function diagramConfig(theme: Theme): MermaidConfig {
  const { background, text, line, node, border, accent, accentBorder } = palettes[theme];
  return {
    theme: "base",
    fontFamily: "'Inter Variable', 'Microsoft YaHei UI', sans-serif",
    htmlLabels: false,
    flowchart: { nodeSpacing: 32, rankSpacing: 48 },
    themeVariables: {
      darkMode: theme === "dark",
      background,
      fontSize: "16px",
      primaryColor: node,
      primaryBorderColor: border,
      primaryTextColor: text,
      secondaryColor: accent,
      secondaryBorderColor: accentBorder,
      secondaryTextColor: text,
      tertiaryColor: background,
      tertiaryBorderColor: border,
      tertiaryTextColor: text,
      lineColor: line,
      arrowheadColor: line,
      edgeLabelBackground: background,
      signalColor: line,
      noteBkgColor: accent,
      noteBorderColor: accentBorder,
      noteTextColor: text,
      activationBorderColor: accentBorder,
      radius: 8,
      strokeWidth: 1.5,
    },
    themeCSS: `
      .node rect.basic:not([rx]), .node rect.basic[rx="0"] { rx: 8px; ry: 8px; }
      .node polygon.label-container { fill: ${accent}; stroke: ${accentBorder}; }
      .node .basic, .flowchart-link { stroke-width: 1.5px; }
      .edgeLabel { font-size: 14px; }
      .edgeLabel rect, .edgeLabel .labelBkg { fill: ${background}; opacity: 1; }
    `,
  };
}
