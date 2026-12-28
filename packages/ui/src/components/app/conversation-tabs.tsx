import { Pin, Plus, X } from "lucide-react";
import { useRef } from "react";
import type { ConversationSummary, WorkspaceProject } from "@omnibuddy/contracts";
import { ConversationMenu } from "@/components/navigation/conversation-menu";
import { ConversationLabel } from "@/components/navigation/conversation-label";
import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useConversationTabDrag } from "@/hooks/use-conversation-tab-drag";
import { useTabStrip } from "@/hooks/use-tab-strip";
import { cn } from "@/lib/utils";
import type { ConversationLists } from "@/stores/conversation-lists";
import { AppIcon } from "./app-icon";
import { ShortcutKeys } from "./shortcut-keys";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface ConversationTabsProps {
  lists: ConversationLists;
  tabs: {
    id: string;
    projectId?: string;
    sessionId?: string;
    project?: WorkspaceProject;
    conversation?: ConversationSummary;
    title: string;
    isRunning: boolean;
    isPinned: boolean;
  }[];
  activeId: string;
  onSelect: (id: string) => void;
  onMove: (id: string, targetId: string) => void;
  onClose: (ids: string[]) => void;
  onNewConversation: () => void;
}

export function ConversationTabs({ lists, tabs, activeId, onSelect, onMove, onClose, onNewConversation }: ConversationTabsProps) {
  // Reordering a background tab should not scroll the strip back to the active one.
  const pinnedCount = tabs.filter((tab) => tab.isPinned).length;
  const { strip, activeButton, navigate } = useTabStrip(tabs, activeId, (index) => onSelect(tabs[index].id), pinnedCount);
  const { draggingId, handlers } = useConversationTabDrag(strip, onMove);
  const newButton = useRef<HTMLButtonElement>(null);
  const tabIds = tabs.map((tab) => tab.id);

  return (
    <div className="ml-1 flex min-w-0 items-center gap-1">
      <div
        ref={strip}
        role="tablist"
        aria-label="对话标签页"
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain empty:hidden [overflow-anchor:none] [scrollbar-width:none]"
      >
        {tabs.map(({ id, projectId, sessionId, project, conversation, title, isRunning, isPinned }, index) => {
          const active = id === activeId;
          const dragging = id === draggingId;
          const movable = (isPinned ? pinnedCount : tabs.length - pinnedCount) > 1;
          const closeTab = () => onClose([id]);
          const initial = graphemes.segment(project?.name.trim() || title.trim()).containing(0)?.segment ?? "新";
          const context = project?.name || "日常对话";
          return (
            <ConversationMenu
              key={id}
              lists={lists}
              projectId={projectId}
              conversation={conversation}
              loadConversation={sessionId && !conversation && project?.hostId ? () => lists.connectRemoteProject(project) : undefined}
              isRunning={isRunning}
              isPinned={isPinned}
              onClose={closeTab}
              tabActions={
                <>
                  <ContextMenuItem onClick={closeTab}>关闭标签页<ShortcutKeys action="tab.close" className="ml-auto" /></ContextMenuItem>
                  <ContextMenuItem disabled={index === 0} onClick={() => onClose(tabIds.slice(0, index))}>
                    关闭左侧标签页
                  </ContextMenuItem>
                  <ContextMenuItem disabled={index === tabs.length - 1} onClick={() => onClose(tabIds.slice(index + 1))}>
                    关闭右侧标签页
                  </ContextMenuItem>
                  <ContextMenuItem disabled={tabs.length === 1} onClick={() => onClose(tabIds.filter((other) => other !== id))}>
                    关闭其他标签页
                  </ContextMenuItem>
                </>
              }
            >
              {(menuOpen, anchor) => (
                <ContextMenuTrigger
                  ref={anchor}
                  data-tab-id={id}
                  data-pinned={isPinned}
                  className={cn(
                    "group/tab corner-squircle relative flex h-7 w-40 items-center rounded-lg",
                    isRunning ? "min-w-32" : "min-w-26",
                    draggingId && !dragging && "motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out",
                    dragging ? "z-10 bg-sidebar-accent text-sidebar-accent-foreground shadow-sm inset-ring inset-ring-sidebar-foreground/10"
                      : active || menuOpen ? "bg-sidebar-foreground/10 text-sidebar-foreground"
                      : "text-sidebar-foreground/70 hover:bg-sidebar-foreground/5 hover:text-sidebar-foreground",
                  )}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault();
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    closeTab();
                  }}
                >
                  <Tooltip disabled={menuOpen || !!draggingId}>
                    <TooltipTrigger
                      {...handlers}
                      ref={active ? activeButton : undefined}
                      type="button"
                      role="tab"
                      id={`conversation-tab-${id}`}
                      aria-controls="conversation-panel"
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      className={cn(
                        "corner-squircle flex size-full min-w-0 items-center gap-1.5 rounded-lg pr-6 pl-1.5 text-[13px] leading-5 outline-none focus-visible:inset-ring focus-visible:inset-ring-ring",
                        movable && !menuOpen && "touch-pan-y",
                        dragging && "cursor-grabbing",
                      )}
                      onClick={() => onSelect(id)}
                      onKeyDown={(event) => navigate(event, index, () => {
                        closeTab();
                        requestAnimationFrame(() => (activeButton.current ?? newButton.current)?.focus());
                      })}
                    >
                      <span aria-hidden="true" className="corner-squircle grid size-4 shrink-0 place-items-center rounded-[4px] bg-sidebar-foreground/10 text-[11px] leading-none">
                        {initial}
                      </span>
                      <span className="sr-only">{context}，</span>
                      {isPinned && <AppIcon icon={Pin} aria-label="已置顶" className="size-3 text-muted-foreground" />}
                      <ConversationLabel title={title} isRunning={isRunning} />
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align="start" className="corner-squircle flex-col items-start gap-1 break-all">
                      <span className="text-tooltip-foreground/75">{context}</span>
                      <span>{title}</span>
                    </TooltipContent>
                  </Tooltip>
                  <button
                    type="button"
                    aria-label={`关闭标签页 ${title}`}
                    tabIndex={-1}
                    className={cn(
                      "corner-squircle absolute right-1 grid size-5 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground",
                      !active && "invisible group-hover/tab:visible group-focus-within/tab:visible pointer-coarse:visible",
                    )}
                    onClick={closeTab}
                  >
                    <AppIcon icon={X} className="size-3.5" aria-hidden />
                  </button>
                </ContextMenuTrigger>
              )}
            </ConversationMenu>
          );
        })}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={<Button ref={newButton} type="button" variant="ghost" size="icon-sm" className="corner-squircle rounded-lg text-muted-foreground transition-none hover:text-foreground" />}
          aria-label="新对话"
          onClick={onNewConversation}
        >
          <AppIcon icon={Plus} aria-hidden />
        </TooltipTrigger>
        <TooltipContent side="bottom">新对话</TooltipContent>
      </Tooltip>
    </div>
  );
}
