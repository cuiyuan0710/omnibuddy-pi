import { useEffect, useState } from "react";
import { MessagesSquare } from "lucide-react";
import type { ConversationSummary, UiRuntime } from "@omnibuddy/contracts";

import { NavigationEmptyRow } from "./navigation-empty-row";
import { ConversationNavigationItem, orderPinnedConversations } from "./conversation-navigation-item";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
} from "@/components/ui/sidebar";
import { useShellStore } from "@/stores/shell-store";

const DAILY_CONVERSATION_GROUP = "daily";
const EMPTY_PINNED_IDS: string[] = [];

interface ConversationNavigationProps {
  runtime: UiRuntime;
  refreshToken: number;
  selectedConversation?: ConversationSummary;
  onSelectConversation: (conversation: ConversationSummary) => void;
  onConversationDeleted: (conversation: ConversationSummary) => void;
}

/** Standalone conversations are the Percho-like daily conversations. */
export function ConversationNavigation({
  runtime,
  refreshToken,
  selectedConversation,
  onSelectConversation,
  onConversationDeleted,
}: ConversationNavigationProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const pinnedIds = useShellStore((state) => state.pinnedConversations[DAILY_CONVERSATION_GROUP] ?? EMPTY_PINNED_IDS);
  const orderedConversations = orderPinnedConversations(conversations, pinnedIds);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    if (!runtime.conversations) {
      setConversations([]);
      setLoading(false);
      return () => { active = false; };
    }
    void runtime.conversations.list().then(
      (items) => {
        if (!active) return;
        setConversations(items);
        setLoading(false);
      },
      () => {
        if (!active) return;
        setConversations([]);
        setError("对话加载失败");
        setLoading(false);
      },
    );
    return () => { active = false; };
  }, [runtime.conversations, refreshToken]);

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:px-1">
      <SidebarGroupLabel className="gap-2 text-sm font-normal text-sidebar-foreground">
        <MessagesSquare aria-hidden="true" />
        对话
      </SidebarGroupLabel>
      <SidebarGroupContent>
        {conversations.length === 0
          ? <NavigationEmptyRow>{loading ? "正在加载对话…" : error || "暂无对话"}</NavigationEmptyRow>
          : (
            <SidebarMenu className="gap-0.5">
              {orderedConversations.map((conversation) => (
                <ConversationNavigationItem
                  key={conversation.id}
                  runtime={runtime}
                  conversation={conversation}
                  groupId={DAILY_CONVERSATION_GROUP}
                  isPinned={pinnedIds.includes(conversation.id)}
                  isActive={isSelectedConversation(conversation, selectedConversation)}
                  className="pl-8"
                  onSelect={() => onSelectConversation(conversation)}
                  onDeleted={() => {
                    setConversations((current) => current.filter((item) => item.id !== conversation.id));
                    onConversationDeleted(conversation);
                  }}
                />
              ))}
            </SidebarMenu>
          )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function isSelectedConversation(conversation: ConversationSummary, selected?: ConversationSummary): boolean {
  return selected?.id === conversation.id
    && selected.cwd === conversation.cwd
    && selected.hostId === conversation.hostId;
}
