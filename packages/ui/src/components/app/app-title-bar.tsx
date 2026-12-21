import { Copy, Menu, Minus, Square, X } from "lucide-react";
import type { HostPlatform, WindowControls } from "@omnibuddy/contracts";

import { useWindowControls } from "@/hooks/use-window-controls";
import { cn } from "@/lib/utils";
import { AppIcon } from "./app-icon";
import { ViewMenuItems } from "./view-menu-items";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface AppTitleBarProps {
  controls: WindowControls;
  platform?: HostPlatform;
  aboutLabel: string;
  onOpenAbout: () => void;
}

const titleBarButtonClass = "rounded-lg text-muted-foreground transition-none hover:text-foreground focus-visible:text-foreground";

export function AppTitleBar({ controls, platform, aboutLabel, onOpenAbout }: AppTitleBarProps) {
  const {
    maximized,
    windowChrome,
    devToolsAvailable,
    error,
    minimize,
    toggleMaximize,
    toggleDevTools,
    reload,
    zoomIn,
    zoomOut,
    resetZoom,
    close,
  } = useWindowControls(controls, platform);
  // macOS 的红绿灯由系统绘制，标题栏只让出安全区，不再重复画一组按钮。
  const usesHostWindowControls = platform === "darwin";

  return (
    <header
      className="relative z-20 flex h-7.5 shrink-0 select-none items-center justify-between bg-sidebar-rail text-sidebar-foreground/50 [app-region:drag]"
      style={windowChrome.leftInsetPx > 0 ? { paddingLeft: `${windowChrome.leftInsetPx}px` } : undefined}
      onDoubleClick={
        usesHostWindowControls
          ? (event) => {
              if (event.target === event.currentTarget) toggleMaximize();
            }
          : undefined
      }
    >
      <nav
        aria-label="标题栏操作"
        className={cn(
          "flex shrink-0 items-center gap-0.5 px-2 [app-region:no-drag]",
          usesHostWindowControls && "pl-0",
        )}
      >
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={<Button type="button" variant="ghost" size="icon-sm" aria-label="应用菜单" className={titleBarButtonClass} />}
                />
              }
            >
              <Menu aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="bottom">应用菜单</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" animated={false} className="corner-squircle w-max min-w-40 max-w-(--available-width)">
            <DropdownMenuItem size="sm" className="px-2 text-xs" aria-haspopup="dialog" onClick={onOpenAbout}>
              <span className="truncate">{aboutLabel}</span>
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="h-7 px-2 text-xs">视图</DropdownMenuSubTrigger>
              <DropdownMenuSubContent animated={false} className="corner-squircle min-w-48 text-xs">
                <ViewMenuItems
                  actions={{ reload, toggleDevTools, zoomIn, zoomOut, resetZoom }}
                  devToolsAvailable={devToolsAvailable}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
        <SidebarTrigger tooltipSide="bottom" className={titleBarButtonClass} />
      </nav>
      {error && <span role="alert" className="truncate px-2 text-xs text-destructive">{error}</span>}
      {usesHostWindowControls ? null : (
        <div role="group" aria-label="窗口控制" className="flex h-full shrink-0 items-center [app-region:no-drag]">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7.5 w-[46px] rounded-none text-muted-foreground transition-none hover:bg-muted/35 hover:text-foreground active:bg-muted/50 focus-visible:text-foreground dark:hover:bg-muted/35"
            aria-label="最小化"
            title="最小化"
            onClick={minimize}
          >
            <AppIcon icon={Minus} aria-hidden="true" className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7.5 w-[46px] rounded-none text-muted-foreground transition-none hover:bg-muted/35 hover:text-foreground active:bg-muted/50 focus-visible:text-foreground dark:hover:bg-muted/35"
            aria-label={maximized ? "还原" : "最大化"}
            title={maximized ? "还原" : "最大化"}
            onClick={toggleMaximize}
          >
            {maximized
              ? <AppIcon icon={Copy} aria-hidden="true" className="size-3.5 -scale-x-100" />
              : <AppIcon icon={Square} aria-hidden="true" className="size-3.5" />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7.5 w-[46px] rounded-none text-muted-foreground transition-none hover:bg-red-600 hover:text-white active:bg-red-700 focus-visible:text-foreground dark:hover:bg-red-600 dark:hover:text-white dark:active:bg-red-700"
            aria-label="关闭"
            title="关闭窗口后继续在后台运行"
            onClick={close}
          >
            <AppIcon icon={X} aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      )}
    </header>
  );
}
