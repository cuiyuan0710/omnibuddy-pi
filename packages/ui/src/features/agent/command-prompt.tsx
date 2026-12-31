import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AgentSkillSummary, UiRuntime, WorkspaceFileScope } from "@omnibuddy/contracts";
import { ChevronDown, ChevronRight, Folder, FolderOpen, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  PromptInput, PromptInputActionMenu, PromptInputActionMenuContent, PromptInputActionMenuItem,
  PromptInputActionMenuTrigger, PromptInputFooter, usePromptInputAttachments,
} from "@/components/ai-elements/prompt-input";
import { AppIcon } from "@/components/app/app-icon";
import { ShortcutKeys } from "@/components/app/shortcut-keys";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useLocalShortcut } from "@/hooks/use-shortcut";
import { userFacingError } from "@/lib/user-facing-error";
import { formatFilePath } from "./files/file-reference";
import type { TreeRow } from "./files/file-tree-model";
import { FileTypeIcon } from "./files/file-type-icon";
import { commandOptions } from "./prompt-commands";
import { promptMenuText, type PromptDocument } from "./prompt-document";
import { PromptEditor, type PromptEditorHandle } from "./prompt-editor";
import { completePromptPath, promptPath } from "./prompt-paths";
import { usePromptFiles } from "./use-prompt-files";

function usePromptSkills(runtime: UiRuntime, open: boolean, hostId?: string, projectId?: string) {
  const [skills, setSkills] = useState<AgentSkillSummary[]>([]);
  useEffect(() => {
    if (!open || !runtime.resourceSettings) return;
    const controls = runtime.resourceSettings.forTarget(hostId ? { kind: "remote", hostId } : { kind: "local" });
    let current = 0;
    async function refresh() {
      const request = ++current;
      try {
        const result = await controls.listSkills(projectId);
        if (request === current) setSkills(result.skills);
      } catch (error) {
        if (request !== current) return;
        setSkills([]);
        toast.error("技能列表加载失败", { description: userFacingError(error, "请检查连接后重试。") });
      }
    }
    void refresh();
    const unsubscribe = runtime.cloud?.subscribe((change) => {
      if (change.type === "resources" || change.type === "snapshot") void refresh();
    });
    return () => {
      current++;
      unsubscribe?.();
    };
  }, [open, runtime.resourceSettings, runtime.cloud, hostId, projectId]);
  return skills;
}

type PromptOption = { name: string; description: string; filePath?: string; row?: TreeRow };

function commandMenu(skills: AgentSkillSummary[], query: string) {
  // Keep the best search match first, even when it belongs to a skill.
  const byLabel = new Map<string, PromptOption[]>();
  for (const option of commandOptions(skills, query)) {
    const label = "filePath" in option ? "技能" : "内置命令";
    const group = byLabel.get(label);
    if (group) group.push(option);
    else byLabel.set(label, [option]);
  }
  const items: PromptOption[] = [];
  const groups = Array.from(byLabel, ([label, options]) => {
    const offset = items.length;
    items.push(...options);
    return { label, options, offset };
  });
  return { items, groups };
}

function fileOption(row: TreeRow, cwd?: string): PromptOption {
  const { entry } = row;
  const suffix = entry.kind === "directory" ? "/" : "";
  return { name: entry.name + suffix, description: formatFilePath(entry.path + suffix, cwd), row };
}

function optionKey(item: PromptOption) {
  return item.row?.key ?? item.name;
}

function PromptActions({ onTrigger }: { onTrigger: (prefix: "/" | "@") => void }) {
  const { openFileDialog } = usePromptInputAttachments();
  const matchShortcut = useLocalShortcut("prompt");
  const [pendingPrefix, setPendingPrefix] = useState<"/" | "@">();
  const itemClass = "corner-squircle h-8 cursor-pointer justify-between rounded-[calc(var(--prompt-header-radius)_-_var(--spacing)_-_1px)] pr-2 pl-3 data-highlighted:bg-accent data-highlighted:text-accent-foreground";
  return (
    <PromptInputActionMenu
      modal={false}
      onOpenChangeComplete={(open) => {
        // Menu items take focus after onClick, so hand it to the editor only once the menu closes.
        if (open || !pendingPrefix) return;
        setPendingPrefix(undefined);
        onTrigger(pendingPrefix);
      }}
    >
      <PromptInputActionMenuTrigger aria-label="添加附件、命令或上下文" className="size-8 cursor-pointer rounded-full text-foreground dark:hover:bg-accent dark:aria-expanded:bg-accent">
        <Plus aria-hidden className="size-5" />
      </PromptInputActionMenuTrigger>
      <PromptInputActionMenuContent
        side="top" sideOffset={6} animated={false}
        finalFocus={pendingPrefix ? false : undefined}
        onKeyDownCapture={(event) => {
          if (event.nativeEvent.isComposing || event.altKey) return;
          const key = matchShortcut(event) === "prompt.attach" ? "attach" : event.key;
          if (key !== "attach" && (event.metaKey || event.ctrlKey || (key !== "/" && key !== "@"))) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.querySelector<HTMLElement>(`[data-action="${key}"]`)?.click();
        }}
        className="corner-squircle w-48 rounded-[var(--prompt-header-radius)] border border-foreground/10 bg-neutral-50 p-1 dark:bg-popover"
      >
        <PromptInputActionMenuItem data-action="attach" className={itemClass} onClick={openFileDialog}>
          图片和文件
          <ShortcutKeys action="prompt.attach" />
        </PromptInputActionMenuItem>
        <DropdownMenuSeparator />
        {(["/", "@"] as const).map((prefix) => (
          <PromptInputActionMenuItem key={prefix} data-action={prefix} className={itemClass} onClick={() => setPendingPrefix(prefix)}>
            {prefix === "/" ? "命令" : "上下文"}
            <Kbd aria-hidden className="corner-squircle h-4.5 min-w-4.5 rounded-md bg-foreground/[0.055] text-foreground/65">{prefix}</Kbd>
          </PromptInputActionMenuItem>
        ))}
      </PromptInputActionMenuContent>
    </PromptInputActionMenu>
  );
}

export function CommandPrompt({
  runtime, hostId, projectId, fileScope, cwd, value, onChange, onSubmit, submitDisabled, placeholder,
  attachments, onAddFiles, onSteer, inline, children,
}: {
  runtime: UiRuntime;
  hostId?: string;
  projectId?: string;
  fileScope?: WorkspaceFileScope;
  cwd?: string;
  value: PromptDocument;
  onChange: (value: PromptDocument) => void;
  onSubmit: (value: PromptDocument) => Promise<void>;
  onSteer?: (value: PromptDocument) => void;
  inline?: boolean;
  submitDisabled: boolean;
  placeholder: string;
  attachments: ReactNode;
  onAddFiles: (files: File[] | FileList) => void;
  children: ReactNode;
}) {
  const listId = useId();
  const input = useRef<PromptEditorHandle>(null);
  useLayoutEffect(() => { if (inline) input.current?.focus(); }, [inline]);
  const activeRow = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(-1);
  const [suggest, setSuggest] = useState(false);
  const [selected, setSelected] = useState<string>();
  const text = useMemo(() => promptMenuText(value), [value]);
  const query = suggest && (cursor === text.length || /\s/.test(text[cursor]))
    ? /^\/([^\s/\uFFFC]*)$/u.exec(text.slice(0, cursor))?.[1] : undefined;
  const skills = usePromptSkills(runtime, query !== undefined, hostId, projectId);
  const path = suggest && query === undefined ? promptPath(text, cursor) : undefined;
  const search = usePromptFiles(runtime.files, fileScope, path?.query);
  const { items, groups } = useMemo(() => query === undefined
    ? { items: search.rows.map((row) => fileOption(row, cwd)), groups: undefined }
    : commandMenu(skills, query), [query, search.rows, skills, cwd]);
  // A sibling may finish loading above the selection while the user navigates.
  const index = selected ? Math.max(0, items.findIndex((item) => optionKey(item) === selected)) : 0;
  const active = items[index];
  const activeFile = active?.row;
  const open = !!active || (!!path && !search.failed);

  useLayoutEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [index, query, active?.name, activeFile?.key, activeFile?.expanded, activeFile?.hint]);

  function updateCursor(next: number) {
    setCursor(next);
    setSelected(undefined);
    setSuggest(next >= 0);
  }

  function select({ name, description, filePath, row }: PromptOption) {
    if (row) {
      if (!path) return;
      const { start, end, reference } = completePromptPath(text, path, row.entry);
      input.current?.insert(start, end, { value: reference, label: row.entry.name, tooltip: description, kind: row.entry.kind });
    } else {
      input.current?.insert(0, cursor, { value: name, label: name, tooltip: filePath || description });
    }
    setSuggest(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!open || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if ((event.key === "ArrowRight" || event.key === "Tab") && activeFile?.entry.kind === "directory") {
      event.preventDefault();
      if (event.repeat) return;
      if (!activeFile.expanded) search.toggle(activeFile.key);
      else {
        const child = search.rows[index + 1];
        if (child?.depth > activeFile.depth) setSelected(child.key);
      }
      return;
    }
    switch (event.key) {
      case "ArrowLeft":
        if (!activeFile || (!activeFile.expanded && !activeFile.depth)) return;
        event.preventDefault();
        if (activeFile.expanded) search.toggle(activeFile.key);
        else setSelected(activeFile.key.slice(0, activeFile.key.lastIndexOf("/")));
        break;
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        if (active) {
          const next = (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          setSelected(optionKey(items[next]));
        }
        break;
      case "Escape":
        event.preventDefault();
        setSuggest(false);
        break;
      case "Tab":
      case "Enter":
        event.preventDefault();
        if (event.repeat) return;
        if (active) select(active);
        else if (!search.loading) setSuggest(false);
        break;
    }
  }

  function renderOption(item: PromptOption, i: number) {
    const { name, description, row } = item;
    const directory = row?.entry.kind === "directory";
    const indent = Math.min((row?.depth ?? 0) * 14, 84);
    return (
      <div
        key={optionKey(item)}
        id={`${listId}-${i}`}
        ref={i === index ? activeRow : undefined}
        role={row ? "treeitem" : "option"}
        aria-level={row ? row.depth + 1 : undefined}
        aria-expanded={row?.expanded}
        aria-selected={i === index}
        aria-label={directory ? description + (row.expanded ? "，按左方向键收起，按 Enter 引用" : "，按 Tab 展开，按 Enter 引用")
          : row ? description : undefined}
        className="corner-squircle flex min-h-8 w-full items-center rounded-[calc(var(--prompt-header-radius)_-_var(--spacing)_-_1px)] leading-5 aria-expanded:scroll-mb-8 aria-selected:bg-foreground/5 dark:aria-selected:bg-foreground/10"
        onPointerMove={() => setSelected(optionKey(item))}
      >
        <button
          type="button"
          tabIndex={-1}
          title={row ? description : `${name}  ${description}`}
          className="relative flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-left"
          style={row ? { paddingLeft: indent + (directory ? 10 : 28) } : undefined}
          onClick={() => {
            if (directory) {
              setSelected(row.key);
              search.toggle(row.key);
            } else select(item);
          }}
        >
          {indent > 0 && (
            <span aria-hidden className="pointer-events-none absolute inset-y-0 left-4 bg-[repeating-linear-gradient(to_right,var(--border)_0_1px,transparent_1px_14px)]" style={{ width: indent }} />
          )}
          {directory ? <>
            <AppIcon icon={row.expanded ? ChevronDown : ChevronRight} className="size-3 text-muted-foreground" aria-hidden />
            <AppIcon icon={row.expanded ? FolderOpen : Folder} className="text-muted-foreground" aria-hidden />
          </> : row ? <FileTypeIcon name={row.entry.name} /> : null}
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className={description ? "max-w-[60%] shrink-0 truncate" : "truncate"}>{name}</span>
            {description && (
              <span className={row ? "truncate text-[0.85em] text-muted-foreground" : "truncate text-foreground/70"}>
                {description}
              </span>
            )}
          </span>
          {row?.hint && <span className="shrink-0 text-xs text-muted-foreground">{row.hint}</span>}
        </button>
        {directory && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={"引用文件夹 " + row.entry.path}
            title="引用文件夹（Enter）"
            className="flex h-8 shrink-0 cursor-pointer items-center px-2.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => select(item)}
          >
            引用
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      {open && (
        <div className={`absolute inset-x-0 z-30 ${inline ? "top-full mt-2" : "bottom-full mb-2"}`} onMouseDown={(event) => event.preventDefault()}>
          <ScrollArea
            className="corner-squircle chat-text overflow-hidden rounded-[var(--prompt-header-radius)] border border-foreground/10 bg-neutral-50 text-popover-foreground shadow-lg dark:bg-popover"
            viewportClassName="corner-squircle h-auto max-h-[clamp(3rem,50dvh-7.5rem,22rem)] scroll-py-1 overscroll-contain"
            contentProps={{
              id: listId,
              role: path ? "tree" : "listbox",
              "aria-label": path ? "文件和文件夹" : "命令和技能",
              "aria-busy": search.loading,
              className: "p-1",
              style: { minWidth: 0 },
            }}
          >
            {groups ? groups.map(({ label, options, offset }) => (
              <div key={label} role="group" aria-label={label}>
                <div aria-hidden className="flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground [&+div]:scroll-mt-7">
                  {label}
                </div>
                {options.map((item, i) => renderOption(item, offset + i))}
              </div>
            )) : items.map(renderOption)}
            {path && (!active || search.hasMore) && (
              <div role="status" className="px-2.5 py-1.5 leading-5 text-muted-foreground">
                {!fileScope || !runtime.files ? "暂无可引用的文件或文件夹"
                  : search.loading ? "正在查找…" : search.hasMore ? "继续输入可缩小范围"
                  : !path.query || path.query.endsWith("/") ? "这个文件夹里没有可选项" : "没有找到匹配的文件或文件夹"}
              </div>
            )}
          </ScrollArea>
        </div>
      )}
      <PromptInput className="relative w-full" multiple onSubmit={() => onSubmit(value)}
        onFilesAdded={(files) => {
          onAddFiles(files);
          input.current?.focus();
        }}
      >
        {attachments}
        <PromptEditor
          ref={input}
          aria-autocomplete="list"
          aria-haspopup={open ? path ? "tree" : "listbox" : undefined}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={active ? `${listId}-${index}` : undefined}
          value={value}
          onSteer={onSteer}
          submitDisabled={submitDisabled}
          onCursor={updateCursor}
          onChange={onChange}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
        />
        <PromptInputFooter>
          <PromptActions onTrigger={(prefix) => input.current?.trigger(prefix)} />
          {children}
        </PromptInputFooter>
      </PromptInput>
    </>
  );
}
