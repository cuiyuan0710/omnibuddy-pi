import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Check, Pencil, Trash2, X } from "lucide-react";
import type { ConversationSummary } from "@omnibuddy/contracts";
import { toast } from "sonner";
import { AppIcon } from "@/components/app/app-icon";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { userFacingError } from "@/lib/user-facing-error";
import { DAILY_CONVERSATION_GROUP, type ConversationLists } from "@/stores/conversation-lists";
import { useShellStore } from "@/stores/shell-store";

interface ConversationMenuProps {
  lists: ConversationLists;
  projectId?: string;
  conversation?: ConversationSummary;
  loadConversation?: () => Promise<boolean>;
  isPinned: boolean;
  isRunning: boolean;
  onClose: () => void;
  tabActions?: ReactNode;
  children: (open: boolean, anchor: RefObject<HTMLDivElement | null>, restore: () => void) => ReactNode;
}

export function ConversationMenu({
  lists, projectId, conversation, loadConversation, isPinned, isRunning, onClose, tabActions, children,
}: ConversationMenuProps) {
  const anchor = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const groupId = projectId ?? DAILY_CONVERSATION_GROUP;
  const setPinned = useShellStore((state) => state.setConversationPinned);

  function changeMenuOpen(open: boolean) {
    setMenuOpen(open);
    if (open && loadConversation && !busy) {
      setBusy(true);
      void loadConversation().then((ready) => {
        if (!ready && lists.groups.getState()[groupId]?.status === "unavailable") toast.error("请检查 SSH 主机连接");
      }).finally(() => setBusy(false));
    }
  }

  async function rename(title: string) {
    if (!conversation || busy) return;
    setBusy(true);
    try {
      await lists.update(groupId, conversation, { title });
      setDialog(null);
    } catch (error) {
      toast.error("无法重命名会话", { description: userFacingError(error, "请重试。") });
    } finally {
      setBusy(false);
    }
  }

  async function toggleArchive() {
    if (!conversation || busy) return;
    const archived = !conversation.archived;
    setBusy(true);
    try {
      await lists.update(groupId, conversation, { archived });
      if (archived) {
        onClose();
        setPinned(groupId, conversation.id, false);
      }
      toast.success(archived ? "会话已归档" : "会话已恢复");
    } catch (error) {
      toast.error(archived ? "无法归档会话" : "无法恢复会话", { description: userFacingError(error, "请重试。") });
    } finally {
      setBusy(false);
    }
  }

  async function deleteConversation() {
    if (!conversation || busy || isRunning) return;
    setBusy(true);
    try {
      await lists.deleteConversation(groupId, conversation);
      setDialog(null);
      onClose();
      setPinned(groupId, conversation.id, false);
    } catch (error) {
      toast.error("无法删除会话", { description: userFacingError(error, "请重试。") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ContextMenu open={menuOpen} onOpenChange={changeMenuOpen}>
        {children(menuOpen || dialog !== null, anchor, () => void toggleArchive())}
        <ContextMenuContent className="corner-squircle min-w-36 animate-none! rounded-xl" finalFocus={dialog ? false : undefined}>
          {conversation ? (
            <>
              <ContextMenuItem disabled={busy} onClick={() => setDialog("rename")}>
                重命名
              </ContextMenuItem>
              {!conversation.archived && (
                <ContextMenuItem disabled={busy} onClick={() => setPinned(groupId, conversation.id, !isPinned)}>
                  {isPinned ? "取消置顶" : "置顶"}
                </ContextMenuItem>
              )}
              <ContextMenuItem disabled={busy} onClick={() => void toggleArchive()}>
                {conversation.archived ? "取消归档" : "归档"}
              </ContextMenuItem>
            </>
          ) : busy && (
            <ContextMenuItem disabled>正在加载会话…</ContextMenuItem>
          )}
          {tabActions && (conversation || busy) && <ContextMenuSeparator className="mx-1" />}
          {tabActions}
          {conversation && (
            <>
              <ContextMenuSeparator className="mx-1" />
              <ContextMenuItem variant="destructive" disabled={busy || isRunning} onClick={() => setDialog("delete")}>
                删除会话
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {conversation && dialog === "rename" && (
        <RenameConversation
          anchor={anchor}
          side={tabActions ? "bottom" : "right"}
          title={conversation.title}
          busy={busy}
          onSave={rename}
          onCancel={() => setDialog(null)}
        />
      )}
      {conversation && dialog === "delete" && (
        <AlertDialog open onOpenChange={(open) => { if (!open && !busy) setDialog(null); }}>
          <AlertDialogContent
            size="sm"
            overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
            className="corner-squircle [&_button]:rounded-[var(--radius)] flex max-h-[min(74vh,44rem)] w-[min(440px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
          >
            <AlertDialogHeader className="grid gap-2 px-5 pt-5 pb-0 text-left place-items-start">
              <AlertDialogTitle className="text-sm font-semibold">删除会话？</AlertDialogTitle>
              <AlertDialogDescription className="max-h-56 overflow-y-auto break-all">
                将删除“{conversation.title}”及其历史记录、文件变更记录和会话附件，此操作无法撤销。工作区文件会保留。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-b-[var(--dialog-radius)] border-0 bg-transparent p-5 pt-4">
              <AlertDialogCancel size="sm" disabled={busy}>取消</AlertDialogCancel>
              <AlertDialogAction size="sm" variant="destructive-solid" disabled={busy || isRunning} onClick={() => void deleteConversation()}>
                <Trash2 aria-hidden="true" />删除会话
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

const control = "rounded-md text-muted-foreground transition-none hover:bg-foreground/10 hover:text-foreground";

function RenameConversation({ anchor, side, title, busy, onSave, onCancel }: {
  anchor: RefObject<HTMLElement | null>;
  side: "bottom" | "right";
  title: string;
  busy: boolean;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(title.replace(/[\r\n\t]+/g, " "));
  const next = name.trim();

  function save() {
    if (!next || busy) return;
    if (next === title) onCancel();
    else onSave(next);
  }

  return (
    <Popover open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <PopoverContent
        anchor={anchor}
        side={side}
        align="start"
        initialFocus={input}
        className="corner-squircle h-9 w-[min(22rem,calc(100vw_-_1.5rem))] animate-none! flex-row items-center gap-0.5 rounded-xl bg-muted py-0 pr-1 pl-2.5 ring-foreground/5"
      >
        <PopoverTitle className="sr-only">重命名会话</PopoverTitle>
        <AppIcon icon={Pencil} className="mr-1 text-muted-foreground" aria-hidden />
        <input
          ref={input}
          aria-label="会话名称"
          placeholder="输入会话名称"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          value={name}
          maxLength={255}
          readOnly={busy}
          onChange={(event) => setName(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.key !== "Enter") return;
            event.preventDefault();
            save();
          }}
        />
        <Button type="button" size="icon-sm" variant="ghost" className={control} aria-label="保存名称" disabled={busy || !next} onClick={save}>
          <Check aria-hidden />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" className={control} aria-label="取消重命名" disabled={busy} onClick={onCancel}>
          <X aria-hidden className="size-3.5" />
        </Button>
      </PopoverContent>
    </Popover>
  );
}
