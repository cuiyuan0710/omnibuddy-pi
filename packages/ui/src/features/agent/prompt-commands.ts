import type { AgentSkillSummary, ConversationHistoryItem, ConversationSummary } from "@omnibuddy/contracts";
import { conversationDisplayTitle } from "@/stores/conversation-lists";
import { isConversationRun, promptLabel } from "./transcript";

const commands = [
  { name: "/compact", description: "总结会话以减少上下文大小" },
  { name: "/export", description: "将完整会话记录导出为 JSON" },
] as const;

export function parsePromptCommand(text: string) {
  const [name] = text.trimStart().split(/\s/, 1);
  const command = commands.find((item) => item.name === name);
  if (command) return { name: command.name, args: text.trimStart().slice(name.length).trim() };
}

export function commandOptions(skills: AgentSkillSummary[], query: string) {
  const search = query.toLowerCase();
  const options = [
    ...commands,
    ...skills.filter((skill) => skill.enabled).map((skill) => ({
      name: `/skill:${skill.name}`, description: skill.description, filePath: skill.filePath,
    })),
  ];
  if (!search) return options;
  const prefixes = [];
  const names = [];
  const descriptions = [];
  for (const option of options) {
    const command = option.name.slice(1).toLowerCase();
    const name = command.replace(/^skill:/, "");
    if (name.startsWith(search) || command.startsWith(search)) prefixes.push(option);
    else if (name.includes(search)) names.push(option);
    else if (option.description.toLowerCase().includes(search)) descriptions.push(option);
  }
  return [...prefixes, ...names, ...descriptions];
}

/** Use the complete transcript already loaded by this tab, including tool results with the host's redactions. */
export function exportConversation(conversation: ConversationSummary, history: ConversationHistoryItem[], filename: string) {
  const title = conversationDisplayTitle(conversation, promptLabel(history.find(isConversationRun)));
  const data = { id: conversation.id, title, createdAt: conversation.createdAt, exportedAt: Date.now(), runs: history };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  const link = document.createElement("a");
  const base = (filename || title).replace(/\.json$/i, "").replace(/[\x00-\x1f<>:"/\\|?*]/g, "_").slice(0, 72).trim();
  link.download = `${base || "OmniBuddy"}.json`;
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
