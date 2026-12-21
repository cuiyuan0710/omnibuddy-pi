import { useEffect } from "react";
import { useStore } from "zustand";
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
import { DAILY_CONVERSATION_GROUP, isConversationRunning, sameConversation, type ConversationLists } from "@/stores/conversation-lists";

const EMPTY_PINNED_IDS: string[] = [];

interface ConversationNavigationProps {
  runtime: UiRuntime;
  conversationLists: ConversationLists;
  selectedConversation?: ConversationSummary;
  onSelectConversation: (conversation: ConversationSummary) => void;
  onConversationDeleted: (conversation: ConversationSummary) => void;
}

/** Standalone conversations are the Percho-like daily conversations. */
export function ConversationNavigation({
  runtime,
  conversationLists,
  selectedConversation,
  onSelectConversation,
  onConversationDeleted,
}: ConversationNavigationProps) {
  const group = useStore(conversationLists.groups, (groups) => groups[DAILY_CONVERSATION_GROUP]);
  const running = useStore(conversationLists.runningSessions);
  const conversations = group?.items ?? [];
  const loading = !group || group.status === "loading";
  const pinnedIds = useShellStore((state) => state.pinnedConversations[DAILY_CONVERSATION_GROUP] ?? EMPTY_PINNED_IDS);
  const orderedConversations = orderPinnedConversations(conversations, pinnedIds);

  useEffect(() => {
    void conversationLists.load();
    return runtime.cloud?.subscribe((change) => {
      if (change.type === "snapshot" || (change.type === "sessions" && !change.projectId)) {
        void conversationLists.load();
      }
    });
  }, [conversationLists, runtime.cloud]);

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
            <SidebarMenu className="gap-0.5">
              {orderedConversations.map((conversation) => (
                <ConversationNavigationItem
                  key={conversation.id}
                  runtime={runtime}
                  conversation={conversation}
                  groupId={DAILY_CONVERSATION_GROUP}
                  isPinned={pinnedIds.includes(conversation.id)}
                  isActive={sameConversation(conversation, selectedConversation)}
                  isRunning={isConversationRunning(running, conversation)}
                  className="pl-8"
                  onSelect={() => onSelectConversation(conversation)}
                  onDeleted={() => {
                    conversationLists.remove(DAILY_CONVERSATION_GROUP, new Set([conversation.id]));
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
