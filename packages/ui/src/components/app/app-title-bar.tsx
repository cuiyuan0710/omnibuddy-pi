import { Copy, Menu, Minus, Square, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { windowChromeConfig, type HostPlatform, type WindowControls } from "@omnibuddy/contracts";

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
  controls?: WindowControls;
  platform?: HostPlatform;
  aboutLabel: string;
  onOpenAbout: () => void;
  onOpenSettings: () => void;
  children?: ReactNode;
}

const titleBarButtonClass = "rounded-lg text-muted-foreground transition-none hover:text-foreground focus-visible:text-foreground";

export function AppTitleBar({ controls, platform, aboutLabel, onOpenAbout, onOpenSettings, children }: AppTitleBarProps) {
  const actions = useWindowControls(controls, platform);
  // macOS 的红绿灯由系统绘制，标题栏只让出安全区，不再重复画一组按钮。
  const usesHostWindowControls = platform === "darwin";

  return (
    <header
      className={cn(
        "relative z-20 flex min-w-0 shrink-0 select-none items-center justify-between bg-sidebar-rail text-sidebar-foreground/50",
        actions ? "h-(--title-bar-height) [app-region:drag]" : "h-11 md:h-(--title-bar-height)",
      )}
      style={{
        "--title-bar-height": `${windowChromeConfig.titleBarHeightPx}px`,
        paddingLeft: actions?.windowChrome.leftInsetPx,
      } as CSSProperties}
      onDoubleClick={
        usesHostWindowControls
          ? (event) => {
              if (event.target === event.currentTarget) void actions?.toggleMaximize();
            }
          : undefined
      }
    >
      <nav
        aria-label="标题栏操作"
        className={cn(
          "flex min-w-0 items-center gap-0.5 px-2 [app-region:no-drag]",
          actions && "mr-12",
          usesHostWindowControls && "pl-0",
        )}
      >
        {actions && (
          <ApplicationMenu actions={actions} aboutLabel={aboutLabel} onOpenAbout={onOpenAbout} />
        )}
        <SidebarTrigger tooltipSide="bottom" className={titleBarButtonClass} />
        {children}
      </nav>
      {!actions && (
        <Button type="button" variant="ghost" size="sm" className="mr-1 text-foreground transition-none md:hidden" onClick={onOpenSettings}>
          设置
        </Button>
      )}
      {actions && !usesHostWindowControls && <WindowButtons actions={actions} />}
    </header>
  );
}

type WindowActions = NonNullable<ReturnType<typeof useWindowControls>>;

function ApplicationMenu({ actions, aboutLabel, onOpenAbout }: Pick<AppTitleBarProps, "aboutLabel" | "onOpenAbout"> & { actions: WindowActions }) {
  return (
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
            <ViewMenuItems actions={actions} devToolsAvailable={actions.devToolsAvailable} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WindowButtons({ actions }: { actions: WindowActions }) {
  const { maximized, minimize, toggleMaximize, close } = actions;
  return (
    <div role="group" aria-label="窗口控制" className="flex h-full shrink-0 items-center [app-region:no-drag]">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-full w-[46px] rounded-none text-muted-foreground transition-none hover:bg-muted/35 hover:text-foreground active:bg-muted/50 focus-visible:text-foreground dark:hover:bg-muted/35"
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
        className="h-full w-[46px] rounded-none text-muted-foreground transition-none hover:bg-muted/35 hover:text-foreground active:bg-muted/50 focus-visible:text-foreground dark:hover:bg-muted/35"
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
        className="h-full w-[46px] rounded-none text-muted-foreground transition-none hover:bg-red-600 hover:text-white active:bg-red-700 focus-visible:text-foreground dark:hover:bg-red-600 dark:hover:text-white dark:active:bg-red-700"
        aria-label="关闭"
        title="关闭窗口后继续在后台运行"
        onClick={close}
      >
        <AppIcon icon={X} aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}
