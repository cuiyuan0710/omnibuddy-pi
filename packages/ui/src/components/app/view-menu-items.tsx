import { shortcutAvailable, type WindowControls } from "@omnibuddy/contracts";
import { Fragment } from "react";

import { ThemeMenuItems } from "./theme-menu-items";
import { useShortcuts } from "@/hooks/use-shortcut";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";

const groups = [["reload", "toggleDevTools"], ["zoomIn", "zoomOut", "resetZoom"]] as const;
type ViewMenuActions = Pick<WindowControls, typeof groups[number][number]>;

interface ViewMenuItemsProps {
  actions?: ViewMenuActions;
  devToolsAvailable?: boolean;
}

/** 标题栏和样式展示共用菜单；窗口操作及缩放状态由 Desktop 的 Electron 窗口持有。 */
export function ViewMenuItems({ actions, devToolsAvailable = false }: ViewMenuItemsProps) {
  const shortcuts = useShortcuts();
  return (
    <>
      <ThemeMenuItems />
      {groups.map((group) => (
        <Fragment key={group[0]}>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {group.map((action) => {
              const { label, keys } = shortcuts[action];
              const disabled = !actions || !shortcutAvailable(shortcuts[action], { devTools: devToolsAvailable });
              return (
                <DropdownMenuItem
                  key={action}
                  size="sm"
                  disabled={disabled}
                  onClick={actions?.[action]}
                  aria-keyshortcuts={disabled ? undefined : keys.join("+")}
                  className="gap-6 text-xs"
                >
                  {label}
                  <DropdownMenuShortcut>{keys.map((key) => key === "Meta" ? "⌘" : key === "Control" ? "Ctrl" : key).join("+")}</DropdownMenuShortcut>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        </Fragment>
      ))}
    </>
  );
}
