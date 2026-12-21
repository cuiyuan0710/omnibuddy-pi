import { useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { zhCN } from "date-fns/locale/zh-CN";
import { Folder, Laptop, Pin, PinOff, Server, Trash2 } from "lucide-react";
import type { ConversationSummary, UiRuntime } from "@omnibuddy/contracts";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { userFacingError } from "@/lib/user-facing-error";
import { useShellStore } from "@/stores/shell-store";
import { NavigationHoverCard } from "./navigation-hover-card";

const EMPTY_PINNED_IDS: string[] = [];

interface ConversationNavigationItemProps {
  runtime: UiRuntime;
  conversation: ConversationSummary;
  projectName?: string;
  groupId: string;
  isPinned: boolean;
  isActive: boolean;
  isRunning: boolean;
  className?: string;
  onSelect: () => void;
  onDeleted: () => void;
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

export function ConversationNavigationItem({
  runtime,
  conversation,
  projectName,
  groupId,
  isPinned,
  isActive,
  isRunning,
  className,
  onSelect,
  onDeleted,
}: ConversationNavigationItemProps) {
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const pinnedConversationIds = useShellStore((state) => state.pinnedConversations[groupId] ?? EMPTY_PINNED_IDS);
  const setPinnedConversations = useShellStore((state) => state.setPinnedConversations);

  function togglePinned(): void {
    setPinnedConversations(
      groupId,
      isPinned
        ? pinnedConversationIds.filter((id) => id !== conversation.id)
        : [conversation.id, ...pinnedConversationIds],
    );
  }

  async function deleteConversation(): Promise<void> {
    if (!runtime.conversations) return;
    setDeleting(true);
    try {
      await runtime.conversations.remove(conversation.id, conversation.cwd, conversation.hostId);
      setPinnedConversations(groupId, pinnedConversationIds.filter((id) => id !== conversation.id));
      setConfirmOpen(false);
      onDeleted();
    } catch (error) {
      toast.error("无法删除会话", { description: userFacingError(error, "请重试。") });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <SidebarMenuItem>
        <ContextMenu open={contextMenuOpen} onOpenChange={setContextMenuOpen}>
          <NavigationHoverCard
            disabled={contextMenuOpen || confirmOpen}
            className="w-80"
            trigger={
              <ContextMenuTrigger
                render={
                  <SidebarMenuButton
                    type="button"
                    className={`${className ?? ""} relative${contextMenuOpen ? " bg-sidebar-accent text-sidebar-accent-foreground" : ""}`}
                    isActive={isActive}
                    onClick={onSelect}
                  />
                }
              >
                <span className="min-w-0 flex-1 truncate">{conversation.title}</span>
                {isRunning && <span className="shrink-0 text-[11px] text-muted-foreground">运行中</span>}
                {isPinned ? <Pin aria-label="已置顶" className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" /> : null}
              </ContextMenuTrigger>
            }
            heading={<ConversationPreviewHeading conversation={conversation} cloud={Boolean(runtime.cloud)} />}
          >
            <div className="flex min-w-0 items-center gap-1.5 text-popover-foreground/80">
              <Folder aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
              <span className="truncate">{projectName ?? "日常对话"}</span>
            </div>
          </NavigationHoverCard>
          <ContextMenuContent align="start" className="min-w-36">
            <ContextMenuItem onClick={togglePinned}>
              {isPinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              {isPinned ? "取消置顶" : "置顶"}
            </ContextMenuItem>
            <ContextMenuSeparator className="mx-1" />
            <ContextMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
              <Trash2 aria-hidden="true" />删除会话
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </SidebarMenuItem>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => { if (!deleting) setConfirmOpen(open); }}>
        <AlertDialogContent
          size="sm"
          overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
          className="corner-squircle [&_button]:rounded-[var(--radius)] flex max-h-[min(74vh,44rem)] w-[min(440px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
        >
          <AlertDialogHeader className="grid gap-2 px-5 pt-5 pb-0 text-left place-items-start">
            <AlertDialogTitle className="text-sm font-semibold">删除会话？</AlertDialogTitle>
            <AlertDialogDescription>
              将删除“{conversation.title}”及其历史记录，此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-b-[var(--dialog-radius)] border-0 bg-transparent p-5 pt-4">
            <AlertDialogCancel size="sm" disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction size="sm" variant="destructive-solid" disabled={deleting} onClick={() => void deleteConversation()}>
              <Trash2 aria-hidden="true" />删除会话
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function orderPinnedConversations(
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

