import { useStore } from "zustand";
import { MessagesSquare } from "lucide-react";
import type { ConversationSummary, UiRuntime } from "@omnibuddy/contracts";

import { NavigationEmptyRow } from "./navigation-empty-row";
import { ConversationNavigationItems } from "./conversation-navigation-item";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
} from "@/components/ui/sidebar";
import { DAILY_CONVERSATION_GROUP, type ConversationLists } from "@/stores/conversation-lists";

interface ConversationNavigationProps {
  runtime: UiRuntime;
  conversationLists: ConversationLists;
  selectedConversation?: ConversationSummary;
  onSelectConversation: (conversation: ConversationSummary) => void;
  onCloseConversation: (conversation: ConversationSummary) => void;
}

/** Standalone conversations are the Percho-like daily conversations. */
export function ConversationNavigation({
  runtime,
  conversationLists,
  selectedConversation,
  onSelectConversation,
  onCloseConversation,
}: ConversationNavigationProps) {
  const group = useStore(conversationLists.groups, (groups) => groups[DAILY_CONVERSATION_GROUP]);
  const conversations = group?.items ?? [];
  const loading = !group || group.status === "loading";

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:px-1">
      <SidebarGroupLabel className="gap-2 text-sm font-normal text-sidebar-foreground">
        <MessagesSquare aria-hidden="true" />
        对话
      </SidebarGroupLabel>
      <SidebarGroupContent>
        {conversations.length === 0 && group?.status === "error" ? (
          <button type="button" className="py-1 pl-8 text-sm text-muted-foreground hover:text-foreground" onClick={() => void conversationLists.load()}>
            重新加载对话
          </button>
        ) : conversations.length === 0
          ? <NavigationEmptyRow>{loading ? "正在加载对话…" : "暂无对话"}</NavigationEmptyRow>
          : (
            <ConversationNavigationItems
              lists={conversationLists}
              cloud={Boolean(runtime.cloud)}
              conversations={conversations}
              selectedConversation={selectedConversation}
              onSelect={onSelectConversation}
              onCloseConversation={onCloseConversation}
            />
          )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
