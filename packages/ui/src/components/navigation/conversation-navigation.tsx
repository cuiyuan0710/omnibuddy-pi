import { useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import type { ConversationSummary, UiRuntime } from "@omnibuddy/contracts";

import { NavigationEmptyRow } from "./navigation-empty-row";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

interface ConversationNavigationProps {
  runtime: UiRuntime;
  refreshToken: number;
  selectedConversationId?: string;
  onSelectConversation: (conversation: ConversationSummary) => void;
}

/** Standalone conversations are the Percho-like daily conversations. */
export function ConversationNavigation({
  runtime,
  refreshToken,
  selectedConversationId,
  onSelectConversation,
}: ConversationNavigationProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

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
      <SidebarGroupLabel className="text-[13px] font-normal text-sidebar-foreground">对话</SidebarGroupLabel>
      <SidebarGroupContent>
        {conversations.length === 0
          ? <NavigationEmptyRow>{loading ? "正在加载对话…" : error || "暂无对话"}</NavigationEmptyRow>
          : (
            <SidebarMenu>
              {conversations.map((conversation) => (
                <SidebarMenuItem key={conversation.id}>
                  <SidebarMenuButton
                    type="button"
                    isActive={selectedConversationId === conversation.id}
                    aria-current={selectedConversationId === conversation.id ? "page" : undefined}
                    title={conversation.cwd}
                    onClick={() => onSelectConversation(conversation)}
                  >
                    <MessageSquare aria-hidden="true" />
                    <span>{conversation.title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
