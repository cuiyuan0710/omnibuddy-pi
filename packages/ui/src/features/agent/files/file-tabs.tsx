import { Check, ChevronDown, FolderOpen, Plus, X } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { AppIcon } from "@/components/app/app-icon";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { FileAction, FileTooltips } from "./file-panel-controls";
import {
  activateFileTab, addFileTab, closeFileTabs, moveFileTab, selectFile, type FilePanelStore, type FileTab,
} from "./file-panel-state";
import { FileTypeIcon } from "./file-type-icon";

const tabType = "application/x-omnibuddy-file-tab";
const tabFade = "min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%-var(--tab-fade-offset,0px)-0.5rem),transparent_calc(100%-var(--tab-fade-offset,0px)))]";

function tabLabel({ path }: FileTab, count: number) {
  if (!path) return count > 1 ? "新标签页" : "文件";
  return path.slice(path.lastIndexOf("/") + 1);
}

export const FileTabs = memo(function FileTabs({ store, panelId }: {
  store: FilePanelStore;
  panelId: string;
}) {
  const tabs = useStore(store, (state) => state.tabs);
  const activeId = useStore(store, (state) => state.activeTabId);
  const strip = useRef<HTMLDivElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const [dropTarget, setDropTarget] = useState<string>();

  useLayoutEffect(() => {
    const element = strip.current!;
    const reveal = () => activeButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || event.deltaX || element.scrollWidth <= element.clientWidth) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    }
    element.addEventListener("wheel", scroll, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", scroll);
    };
  }, [tabs, activeId]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const { key } = event;
    if (key === "Delete") {
      event.preventDefault();
      closeFileTabs(store, tabs[index].id);
      const next = store.getState().activeTabId;
      document.getElementById(`${panelId}-${next}`)?.focus();
      return;
    }
    const next = key === "Home" ? tabs[0]
      : key === "End" ? tabs.at(-1)
      : key === "ArrowLeft" ? tabs.at(index - 1)
      : key === "ArrowRight" ? tabs[(index + 1) % tabs.length]
      : undefined;
    if (!next) return;
    event.preventDefault();
    activateFileTab(store, next);
    document.getElementById(`${panelId}-${next.id}`)?.focus();
  }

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
            const label = tabLabel(tab, tabs.length);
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
                    onKeyDown={(event) => navigate(event, index)}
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
                      {tab.path ? <FileTypeIcon name={label} /> : <AppIcon icon={FolderOpen} className="size-3.5" aria-hidden />}
                      <span className="shrink-0">{label}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipTrigger
                    type="button"
                    payload="关闭标签页"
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
                <ContextMenuContent className="corner-squircle animate-none! rounded-xl">
                  <ContextMenuItem onClick={() => closeFileTabs(store, tab.id)}>关闭标签页</ContextMenuItem>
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
      <FileAction icon={Plus} label="新建文件标签页" onClick={() => addFileTab(store)} />
    </div>
  );
});

function TabOverview({ store, tabs, activeId }: { store: FilePanelStore; tabs: FileTab[]; activeId: string }) {
  const [open, setOpen] = useState(false);
  const recent = useStore(store, (state) => state.recentlyClosed);

  function row(tab: FileTab, closed = false) {
    const name = tabLabel(tab, tabs.length);
    return (
      <CommandItem
        key={tab.id}
        value={tab.id}
        keywords={[tab.path ?? name]}
        showIndicator={false}
        className="corner-squircle gap-1.5 rounded-lg text-xs"
        onSelect={() => {
          if (closed && tab.path) selectFile(store, tab.path);
          else activateFileTab(store, tab);
          setOpen(false);
        }}
      >
        {tab.path ? <FileTypeIcon name={name} /> : <AppIcon icon={FolderOpen} className="text-muted-foreground" aria-hidden />}
        <TooltipTrigger render={<span />} className={tabFade} payload={tab.path ?? name}>
          <span className="block">{name}</span>
          {tab.path && tab.path !== name && <span className="block text-muted-foreground">{tab.path}</span>}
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
      <PopoverContent align="start" aria-label="标签页总览" className="corner-squircle w-72 max-w-(--available-width) animate-none! rounded-xl p-1.5">
        <Command
          className="corner-squircle h-auto rounded-lg!"
          filter={(_, search, keywords) => {
            const path = keywords?.[0]?.toLowerCase() ?? "";
            return search.toLowerCase().trim().split(/\s+/).every((term) => path.includes(term)) ? 1 : 0;
          }}
        >
          <CommandInput
            placeholder="搜索标签页或路径"
            wrapperClassName="corner-squircle border-0 inset-ring inset-ring-input/30 transition-none"
            className="pr-2 text-xs"
          />
          <ScrollArea
            viewportClassName="h-auto max-h-[min(45vh,20rem)] scroll-py-1 overscroll-contain"
            contentProps={{ style: { minWidth: 0 } }}
          >
            <CommandList className="max-h-none overflow-visible">
              <CommandEmpty>没有匹配的标签页</CommandEmpty>
              <CommandGroup heading="已打开" className="p-0">{tabs.map((tab) => row(tab))}</CommandGroup>
              {recent.length > 0 && (
                <CommandGroup heading="最近关闭" className="p-0">{recent.map((tab) => row(tab, true))}</CommandGroup>
              )}
            </CommandList>
          </ScrollArea>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
