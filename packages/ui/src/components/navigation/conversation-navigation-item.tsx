import { useState } from "react";
import { useStore } from "zustand";
import { formatDistanceToNowStrict } from "date-fns";
import { zhCN } from "date-fns/locale/zh-CN";
import { Archive, ChevronDown, ChevronRight, Folder, Laptop, Pin, Server } from "lucide-react";
import type { ConversationSummary, WorkspaceProject } from "@omnibuddy/contracts";

import { ContextMenuTrigger } from "@/components/ui/context-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { DAILY_CONVERSATION_GROUP, isConversationRunning, sameConversation, type ConversationLists } from "@/stores/conversation-lists";
import { useShellStore } from "@/stores/shell-store";
import { ConversationLabel } from "./conversation-label";
import { ConversationMenu } from "./conversation-menu";
import { NavigationHoverCard } from "./navigation-hover-card";

const EMPTY_PINNED_IDS: string[] = [];

interface ConversationNavigationItemsProps {
  lists: ConversationLists;
  cloud: boolean;
  conversations: ConversationSummary[];
  project?: WorkspaceProject;
  selectedConversation?: ConversationSummary;
  onSelect: (conversation: ConversationSummary) => void;
  onCloseConversation: (conversation: ConversationSummary) => void;
}

function ConversationPreviewHeading({ conversation, cloud }: { conversation: ConversationSummary; cloud: boolean }) {
  const Device = cloud || conversation.hostId ? Server : Laptop;
  const { modifiedAt } = conversation;
  return (
    <>
      <span className="truncate font-semibold">{conversation.title}</span>
      <Device
        aria-label={cloud ? "官方云端环境" : conversation.hostId ? "远程主机" : "本机"}
        className="size-3.5 shrink-0 text-muted-foreground"
        strokeWidth={1.5}
      />
      <time
        className="ml-auto shrink-0 whitespace-nowrap text-muted-foreground font-normal"
        dateTime={new Date(modifiedAt).toISOString()}
      >
        {Date.now() - modifiedAt < 60_000 ? "刚刚" : formatDistanceToNowStrict(modifiedAt, {
          locale: zhCN, addSuffix: true, roundingMethod: "floor",
        })}
      </time>
    </>
  );
}

export function ConversationNavigationItems({
  lists, cloud, conversations, project, selectedConversation, onSelect, onCloseConversation,
}: ConversationNavigationItemsProps) {
  const [showArchived, setShowArchived] = useState(false);
  const groupId = project?.id ?? DAILY_CONVERSATION_GROUP;
  const pinnedIds = useShellStore((state) => state.pinnedConversations[groupId] ?? EMPTY_PINNED_IDS);
  const running = useStore(lists.runningSessions);
  const visible = orderPinnedConversations(conversations.filter((item) => !item.archived), pinnedIds);
  const archived = conversations.filter((item) => item.archived);

  function row(conversation: ConversationSummary) {
    const isPinned = !conversation.archived && pinnedIds.includes(conversation.id);
    const isRunning = isConversationRunning(running, conversation);
    return (
      <SidebarMenuItem key={conversation.id}>
        <ConversationMenu
          lists={lists}
          projectId={project?.id}
          conversation={conversation}
          isPinned={isPinned}
          isRunning={isRunning}
          onClose={() => onCloseConversation(conversation)}
        >
          {(open, anchor, restore) => (
            <NavigationHoverCard
              disabled={open}
              className="w-80"
              trigger={
                <ContextMenuTrigger
                  ref={anchor}
                  render={
                    <SidebarMenuButton
                      type="button"
                      className={`relative pl-8${open ? " bg-sidebar-accent text-sidebar-accent-foreground" : ""}`}
                      isActive={sameConversation(conversation, selectedConversation)}
                      onClick={conversation.archived ? restore : () => onSelect(conversation)}
                    />
                  }
                >
                  <ConversationLabel title={conversation.title} isRunning={isRunning} />
                  {isPinned && <Pin aria-label="已置顶" className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />}
                  {conversation.archived && <span className="shrink-0 text-xs text-muted-foreground">恢复</span>}
                </ContextMenuTrigger>
              }
              heading={<ConversationPreviewHeading conversation={conversation} cloud={cloud} />}
            >
              <div className="flex min-w-0 items-center gap-1.5 text-popover-foreground/80">
                <Folder aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                <span className="truncate">{project?.name ?? "日常对话"}</span>
              </div>
            </NavigationHoverCard>
          )}
        </ConversationMenu>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenu className={project ? "mt-0.5 gap-0.5" : "gap-0.5"}>
      {visible.map(row)}
      {archived.length > 0 && (
        <SidebarMenuItem>
          <SidebarMenuButton
            type="button"
            className="text-muted-foreground"
            aria-expanded={showArchived}
            onClick={() => setShowArchived(!showArchived)}
          >
            <Archive aria-hidden className="size-3.5" />
            <span className="flex-1">已归档（{archived.length}）</span>
            {showArchived ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          </SidebarMenuButton>
          {showArchived && <SidebarMenu className="gap-0.5">{archived.map(row)}</SidebarMenu>}
        </SidebarMenuItem>
      )}
    </SidebarMenu>
  );
}

function orderPinnedConversations(
  conversations: ConversationSummary[],
  pinnedIds: string[],
): ConversationSummary[] {
  const conversationsById = new Map(conversations.map((conversation) => [conversation.id, conversation]));
  const pinned = pinnedIds.flatMap((id) => {
    const conversation = conversationsById.get(id);
    return conversation ? [conversation] : [];
  });
  const pinnedIdsSet = new Set(pinned.map((conversation) => conversation.id));
  return [...pinned, ...conversations.filter((conversation) => !pinnedIdsSet.has(conversation.id))];
}

