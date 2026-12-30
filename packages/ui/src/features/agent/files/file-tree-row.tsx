import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react";
import { memo } from "react";
import { toast } from "sonner";
import { AppIcon } from "@/components/app/app-icon";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { FileBrowserProps } from "./file-panel-state";
import { formatFilePath } from "./file-reference";
import type { TreeRow } from "./file-tree-model";
import { FileTypeIcon } from "./file-type-icon";

const labels = { M: "已修改", A: "已新增", D: "已删除", R: "已重命名", U: "未跟踪", C: "存在冲突", I: "已忽略" };

export async function copyFilePath(path: string, cwd?: string) {
  try {
    await navigator.clipboard.writeText(formatFilePath(path, cwd));
    toast.success(cwd ? "已复制绝对路径" : "已复制相对路径");
  } catch {
    toast.error("复制路径失败");
  }
}

type FileLocationAction = { label: string; onClick: () => void };

export function fileManagerAction({ controls, scope }: Pick<FileBrowserProps, "controls" | "scope">, path: string): FileLocationAction | undefined {
  const reveal = controls.revealInFolder;
  if (!reveal || (scope.kind === "project" && scope.hostId)) return;
  return {
    label: "在文件管理器中定位",
    onClick: () => void reveal(scope, path).catch(() => toast.error("无法在文件管理器中定位")),
  };
}

export function FileMenuItems({ cwd, path, action, onOpen, location, dropdown }: {
  cwd?: string; path: string; action: string; onOpen?: () => void; location?: FileLocationAction; dropdown?: boolean;
}) {
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator;
  const menuClass = "corner-squircle w-max min-w-36 animate-none! rounded-xl";
  const items = <>
    {onOpen && <Item onClick={onOpen}>{action}</Item>}
    {onOpen && location && <Item onClick={location.onClick}>{location.label}</Item>}
    {onOpen && <Separator />}
    <Item onClick={() => void copyFilePath(path)}>复制相对路径</Item>
    {cwd && <Item onClick={() => void copyFilePath(path, cwd)}>复制绝对路径</Item>}
  </>;
  return dropdown
    ? <DropdownMenuContent align="end" animated={false} className={menuClass}>{items}</DropdownMenuContent>
    : <ContextMenuContent className={menuClass}>{items}</ContextMenuContent>;
}

export const FileTreeRow = memo(function FileTreeRow({ controls, scope, cwd, row, selected, search, onOpen, index }: {
  cwd?: string;
  row: TreeRow;
  selected: boolean;
  search: boolean;
  index: number;
  onOpen: (row: TreeRow) => void;
} & Pick<FileBrowserProps, "controls" | "scope">) {
  const { entry, depth, status, expanded, missing } = row;
  const { name, path } = entry;
  const directory = entry.kind === "directory";
  const canOpen = directory || !missing;
  const indent = Math.min(depth * 14, 84);
  const change = status && status !== "I";
  const note = status && (directory && change ? "包含 Git 变更" : labels[status]);
  const action = !directory ? "打开文件" : search ? "在目录树中定位" : expanded ? "折叠目录" : "展开目录";
  return (
    <ContextMenu>
      <ContextMenuTrigger className="group/entry block h-full">
        <TooltipTrigger
          type="button"
          role="treeitem"
          data-row={index}
          tabIndex={-1}
          aria-level={depth + 1}
          aria-current={selected || undefined}
          aria-expanded={expanded}
          aria-disabled={!canOpen || undefined}
          payload={note ? path + " · " + note : path}
          className={cn(
            "corner-squircle relative flex w-full items-center gap-1.5 rounded-lg pr-2 text-left text-xs outline-none hover:bg-muted/70 group-data-popup-open/entry:bg-muted focus-visible:inset-ring focus-visible:inset-ring-ring aria-[current=true]:bg-muted aria-[current=true]:font-medium",
            "h-full",
            search && "pl-2",
          )}
          style={{ paddingLeft: search ? undefined : indent + (directory ? 4 : 22), color: status && "var(--file-git-" + status + ")" }}
          onClick={() => { if (canOpen) onOpen(row); }}
        >
          {indent > 0 && (
            <span aria-hidden className="pointer-events-none absolute inset-y-0 left-[10px] bg-[repeating-linear-gradient(to_right,var(--border)_0_1px,transparent_1px_14px)]" style={{ width: indent }} />
          )}
          {directory ? <>
            {!search && <AppIcon icon={expanded ? ChevronDown : ChevronRight} className="size-3 text-muted-foreground" aria-hidden />}
            <AppIcon icon={expanded ? FolderOpen : Folder} className="size-3.5 text-muted-foreground" aria-hidden />
          </> : <FileTypeIcon name={name} />}
          <span className="min-w-0 flex-1">
            <span className={cn("block truncate", missing && !directory && "line-through")}>{name}</span>
            {search && <span className="block truncate text-[11px] font-normal text-muted-foreground">{path}</span>}
          </span>
          {row.hint && <span className="shrink-0 text-[11px] text-muted-foreground">{row.hint}</span>}
          {change && (directory ? (
            <span role="img" aria-label={note} className="mx-0.5 size-[5px] shrink-0 rounded-full bg-current" />
          ) : (
            <span aria-label={note} className="shrink-0 text-[11px] font-semibold">{status}</span>
          ))}
        </TooltipTrigger>
      </ContextMenuTrigger>
      <FileMenuItems cwd={cwd} path={path} action={action} onOpen={canOpen ? () => onOpen(row) : undefined}
        location={fileManagerAction({ controls, scope }, path)} />
    </ContextMenu>
  );
});
