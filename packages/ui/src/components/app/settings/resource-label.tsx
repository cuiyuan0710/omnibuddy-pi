export const RESOURCE_LABELS = {
  tools: { name: "智能体", suffix: "Agent" },
  plugins: { name: "图表与图示", suffix: "" },
  skills: { name: "技能", suffix: "Skills" },
  mcp: { name: "连接器", suffix: "MCP" },
};

export function ResourceLabel({ type }: { type: keyof typeof RESOURCE_LABELS }) {
  const { name, suffix } = RESOURCE_LABELS[type];
  return (
    <span>
      {name}
      {suffix && <span className="text-[length:calc(1em_-_2px)] font-normal text-muted-foreground"> {suffix}</span>}
    </span>
  );
}
