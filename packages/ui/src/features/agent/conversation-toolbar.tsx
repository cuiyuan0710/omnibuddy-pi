import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useStore } from "zustand";
import { PanelRight, Search } from "lucide-react";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { AppIcon } from "@/components/app/app-icon";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConversationSearch } from "./conversation-search";
import { ConversationSidePanel } from "./conversation-side-panel";
import { FilePanel, type FilePanelProps } from "./files/file-panel";
import type { FilePanelStore } from "./files/file-panel-state";

type ToolbarProps = {
  title?: string;
  conversation: RefObject<StickToBottomContext | null>;
  fileStore: FilePanelStore;
  files?: Omit<FilePanelProps, "store">;
};

const actionStyle = "corner-squircle rounded-lg text-muted-foreground transition-none hover:text-foreground aria-expanded:text-foreground";

export function ConversationToolbar({ title, conversation, files, fileStore }: ToolbarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const panelOpen = useStore(fileStore, (state) => state.open);
  const panelWidth = useStore(fileStore, (state) => state.width);
  const searchButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const panelLabel = panelOpen ? "隐藏文件面板" : "显示文件面板";
  const canSearch = Boolean(title);

  useEffect(() => {
    if (!canSearch) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const find = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f";
      const close = event.key === "Escape" && searchOpen;
      if ((!find && !close) || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      if (find) {
        setSearchOpen(true);
        input.current?.focus();
        input.current?.select();
      } else {
        setSearchOpen(false);
        searchButton.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canSearch, searchOpen]);

  return (
    <>
      <header className="relative z-20 col-start-1 row-start-1 flex h-11 min-w-0 items-center justify-end gap-1 bg-background pr-3 pl-5">
        {title && (
          <>
            <h2 id="agent-workspace-title" className="mr-auto min-w-0 truncate text-sm font-semibold" title={title}>
              {title}
            </h2>
            <Tooltip>
              <TooltipTrigger
                render={<Button ref={searchButton} type="button" variant="ghost" size="icon" className={actionStyle} />}
                aria-label="搜索对话内容"
                aria-keyshortcuts="Control+f Meta+f"
                aria-expanded={searchOpen}
                onClick={() => setSearchOpen(!searchOpen)}
              >
                <AppIcon icon={Search} aria-hidden />
              </TooltipTrigger>
              <TooltipContent>搜索对话内容</TooltipContent>
            </Tooltip>
          </>
        )}
        {files && (
          <Tooltip>
            <TooltipTrigger
              render={<Button type="button" variant="ghost" size="icon" className={actionStyle} />}
              aria-label={panelLabel}
              aria-expanded={panelOpen}
              aria-controls={panelOpen ? panelId : undefined}
              onClick={() => fileStore.setState({ open: !panelOpen })}
            >
              <AppIcon icon={PanelRight} aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{panelLabel}</TooltipContent>
          </Tooltip>
        )}
        {canSearch && searchOpen && (
          <ConversationSearch
            input={input}
            conversation={conversation}
            onClose={() => {
              setSearchOpen(false);
              searchButton.current?.focus();
            }}
          />
        )}
      </header>
      {panelOpen && files && (
        <ConversationSidePanel id={panelId} width={panelWidth} onResize={(width) => fileStore.setState({ width })}>
          <FilePanel {...files} store={fileStore} />
        </ConversationSidePanel>
      )}
    </>
  );
}
