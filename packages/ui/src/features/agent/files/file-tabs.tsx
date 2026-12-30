import { Check, ChevronDown, FolderOpen, Plus, SquarePlus, X } from "lucide-react";
import { memo, useState } from "react";
import { useStore } from "zustand";
import { AppIcon } from "@/components/app/app-icon";
import { ShortcutKeys } from "@/components/app/shortcut-keys";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { FileAction, FileTooltips } from "./file-panel-controls";
import {
  activateFileTab, closeFileTabs, moveFileTab, openPanelTab, selectFile, type FilePanelStore, type FileTab,
} from "./file-panel-state";
import { FileTypeIcon } from "./file-type-icon";
import { ReviewIcon } from "./review-controls";
import { tabFade, useTabStrip } from "@/hooks/use-tab-strip";

const tabType = "application/x-omnibuddy-file-tab";
const tabMenuClass = "corner-squircle max-h-(--available-height) animate-none! rounded-xl p-1 shadow-lg ring-0";
const tabGroupClass = "p-0 text-popover-foreground **:[[cmdk-group-heading]]:px-1.5 **:[[cmdk-group-heading]]:py-1";

function tabLabel({ view, path }: FileTab) {
  if (view === "review") return "审查";
  if (!path) return view === "create" ? "创建" : "文件";
  return path.slice(path.lastIndexOf("/") + 1);
}

export const FileTabs = memo(function FileTabs({ store, panelId }: {
  store: FilePanelStore;
  panelId: string;
}) {
  const tabs = useStore(store, (state) => state.tabs);
  const activeId = useStore(store, (state) => state.activeTabId);
  const { strip, activeButton, navigate } = useTabStrip(tabs, activeId, (index) => activateFileTab(store, tabs[index]));
  const [dropTarget, setDropTarget] = useState<string>();

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/70 px-2">
      <TabOverview store={store} tabs={tabs} activeId={activeId} />
      <ScrollArea
        horizontal
        viewportRef={strip}
        className="h-full min-w-0 *:data-[orientation=horizontal]:h-1.5!"
        viewportClassName="overscroll-x-contain"
        contentProps={{
          role: "tablist",
          "aria-label": "文件标签页",
          className: "grid h-full grid-flow-col auto-cols-[minmax(--spacing(20),--spacing(39))] items-center gap-1",
        }}
      >
        <FileTooltips disabled={dropTarget !== undefined}>
          {tabs.map((tab, index) => {
            const active = tab.id === activeId;
            const label = tabLabel(tab);
            const title = tab.path ?? label;
            return (
              <ContextMenu key={tab.id}>
                <ContextMenuTrigger
                  className={cn(
                    "group/tab corner-squircle relative flex h-7 min-w-0 items-center rounded-lg text-muted-foreground hover:text-foreground",
                    active ? "bg-muted text-foreground" : "hover:bg-muted/60",
                    dropTarget === tab.id && "inset-ring inset-ring-ring",
                  )}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault();
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    closeFileTabs(store, tab.id);
                  }}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes(tabType)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTarget(tab.id);
                  }}
                  onDrop={(event) => {
                    const source = event.dataTransfer.getData(tabType);
                    if (!source) return;
                    event.preventDefault();
                    moveFileTab(store, source, tab.id);
                    setDropTarget(undefined);
                  }}
                >
                  <TooltipTrigger
                    ref={active ? activeButton : undefined}
                    type="button"
                    role="tab"
                    id={`${panelId}-${tab.id}`}
                    aria-controls={panelId}
                    aria-selected={active}
                    aria-label={title}
                    tabIndex={active ? 0 : -1}
                    payload={title}
                    delay={1500}
                    className="corner-squircle flex size-full min-w-0 items-center rounded-lg pr-1 pl-2 text-xs outline-none focus-visible:inset-ring focus-visible:inset-ring-ring aria-selected:font-medium"
                    onClick={() => activateFileTab(store, tab)}
                    onKeyDown={(event) => navigate(event, index, () => {
                      closeFileTabs(store, tab.id);
                      const next = store.getState().activeTabId;
                      document.getElementById(`${panelId}-${next}`)?.focus();
                    })}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(tabType, tab.id);
                      setDropTarget(tab.id);
                    }}
                    onDragEnd={() => setDropTarget(undefined)}
                  >
                    <span
                      className={cn(
                        tabFade,
                        "flex items-center gap-1.5",
                        active
                          ? "[--tab-fade-offset:1.25rem]"
                          : "group-hover/tab:[--tab-fade-offset:1.25rem] group-focus-within/tab:[--tab-fade-offset:1.25rem]",
                      )}
                    >
                      {tab.path ? <FileTypeIcon name={label} /> : <AppIcon icon={tab.view === "review" ? ReviewIcon : tab.view === "create" ? SquarePlus : FolderOpen} className="size-3.5" aria-hidden />}
                      <span className="shrink-0">{label}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipTrigger
                    type="button"
                    payload={<>关闭标签页<ShortcutKeys action="tab.close" /></>}
                    aria-label={`关闭 ${title}`}
                    tabIndex={-1}
                    className={cn(
                      "corner-squircle absolute right-1 grid size-5 place-items-center rounded-md hover:bg-foreground/10",
                      !active && "invisible group-hover/tab:visible group-focus-within/tab:visible",
                    )}
                    onClick={() => closeFileTabs(store, tab.id)}
                  >
                    <AppIcon icon={X} className="size-3.5" aria-hidden />
                  </TooltipTrigger>
                </ContextMenuTrigger>
                <ContextMenuContent className={tabMenuClass}>
                  <ContextMenuItem onClick={() => closeFileTabs(store, tab.id)}>
                    关闭标签页<ShortcutKeys action="tab.close" className="ml-auto" />
                  </ContextMenuItem>
                  <ContextMenuItem disabled={tabs.length < 2} onClick={() => closeFileTabs(store, tab.id, "others")}>
                    关闭其他标签页
                  </ContextMenuItem>
                  <ContextMenuItem onClick={() => closeFileTabs(store, tab.id, "all")}>关闭全部标签页</ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </FileTooltips>
      </ScrollArea>
      <FileAction icon={Plus} label="新建标签页" onClick={() => openPanelTab(store, "create")} />
    </div>
  );
});

function TabOverview({ store, tabs, activeId }: { store: FilePanelStore; tabs: FileTab[]; activeId: string }) {
  const [open, setOpen] = useState(false);
  const recent = useStore(store, (state) => state.recentlyClosed);

  function row(tab: FileTab, closed = false) {
    const name = tabLabel(tab);
    return (
      <CommandItem
        key={tab.id}
        value={tab.id}
        keywords={[tab.path ?? name]}
        showIndicator={false}
        highlightSelected={false}
        className="gap-1.5 rounded-md px-1.5 py-1 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[selected=true]:*:[svg]:text-accent-foreground"
        onSelect={() => {
          if (closed && tab.path) selectFile(store, tab.path);
          else activateFileTab(store, tab);
          setOpen(false);
        }}
      >
        {tab.path ? <FileTypeIcon name={name} /> : <AppIcon icon={tab.view === "review" ? ReviewIcon : tab.view === "create" ? SquarePlus : FolderOpen} className="text-muted-foreground" aria-hidden />}
        <TooltipTrigger render={<span />} className={tabFade} payload={tab.path ?? name}>
          <span className="block">{name}</span>
          {tab.path && tab.path !== name && <span className="block text-xs text-muted-foreground">{tab.path}</span>}
        </TooltipTrigger>
        {tab.id === activeId && <AppIcon icon={Check} aria-label="当前标签页" />}
      </CommandItem>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        render={
          <PopoverTrigger
            render={<Button type="button" variant="ghost" size="icon-sm" className="corner-squircle rounded-lg text-muted-foreground transition-none" />}
          />
        }
        disabled={open}
        payload="标签页总览"
        aria-label="标签页总览"
      >
        <AppIcon icon={ChevronDown} aria-hidden />
      </TooltipTrigger>
      <PopoverContent align="start" aria-label="标签页总览" className={cn(tabMenuClass, "w-72 max-w-(--available-width)")}>
        <Command
          className="h-auto rounded-none! bg-transparent"
          filter={(_, search, keywords) => {
            const path = keywords?.[0]?.toLowerCase() ?? "";
            return search.toLowerCase().trim().split(/\s+/).every((term) => path.includes(term)) ? 1 : 0;
          }}
        >
          <CommandInput
            placeholder="搜索标签页或路径"
            wrapperClassName="rounded-none! border-0 border-b border-border bg-transparent transition-none dark:bg-transparent"
            className="pr-1.5"
          />
          <ScrollArea
            viewportClassName="h-auto max-h-[min(45vh,20rem,calc(var(--available-height)-2.5rem))] scroll-py-1 overscroll-contain"
            contentProps={{ style: { minWidth: 0 } }}
          >
            <CommandList className="max-h-none overflow-visible">
              <CommandEmpty>没有匹配的标签页</CommandEmpty>
              <CommandGroup heading="已打开" className={tabGroupClass}>{tabs.map((tab) => row(tab))}</CommandGroup>
              {recent.length > 0 && <>
                <CommandSeparator className="my-1" />
                <CommandGroup heading="最近关闭" className={tabGroupClass}>{recent.map((tab) => row(tab, true))}</CommandGroup>
              </>}
            </CommandList>
          </ScrollArea>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
