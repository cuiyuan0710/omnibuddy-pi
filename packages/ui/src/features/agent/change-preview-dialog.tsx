import type { ChangeAction, ChangePreviewFile, ConversationRun } from "@omnibuddy/contracts";
import { ChevronRight, ChevronUp } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TooltipTrigger } from "@/components/ui/tooltip";
import { userFacingError } from "@/lib/user-facing-error";
import { ChangeFileName, ChangeStats } from "./files/diff-view";
import { FileTooltips } from "./files/file-panel-controls";

function fileName({ path }: ChangePreviewFile) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function changeSummary(action: ChangeAction, files: ChangePreviewFile[]) {
  const undo = action === "undo";
  if (files.length === 1) {
    const file = files[0];
    if (file.contentChanged) return `文件在${undo ? "本轮" : "撤销"}之后又有改动。`;
    if (file.reason) return file.reason;
    if (file.operation === "delete") return "将删除本轮新建的文件。";
    if (file.operation === "create") return "将重新创建此文件。";
    return undo ? "文件将恢复到本轮修改前的状态。" : "将重新应用本轮对此文件的修改。";
  }

  const modified = files.filter((file) => file.operation === "modify").length;
  const added = files.length - modified;
  if (undo) {
    if (!added) return `${modified} 个文件将恢复到本轮修改前的状态。`;
    if (!modified) return `将删除本轮新建的 ${added} 个文件。`;
    return `将还原 ${modified} 个文件，并删除本轮新建的 ${added} 个文件。`;
  }
  if (!modified) return `将重新创建 ${added} 个文件。`;
  const edits = `将重新应用本轮对 ${modified} 个文件的修改`;
  return added ? `${edits}，并重新创建 ${added} 个文件。` : edits + "。";
}

function previewLabel(file: ChangePreviewFile, action: ChangeAction) {
  if (file.contentChanged) return "已修改";
  if (file.reason) return file.reason.replace(/^文件已被/, "已").split(/[，。]/, 1)[0];
  if (file.operation === "modify") return action === "undo" ? "恢复" : "修改";
  return file.operation === "create" ? "新建" : "删除";
}

function PreviewFiles({ action, files, changes }: { action: ChangeAction; files: ChangePreviewFile[]; changes?: ConversationRun["changes"] }) {
  const counts = new Map<string, number>();
  for (const file of files) {
    const name = fileName(file);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return (
    <FileTooltips>
      <ul className="text-sm">
        {files.map((file, index) => (
          <TooltipTrigger key={index} render={<li />}
            payload={file.reason ? <span>{file.path}<br />{file.reason}</span> : file.path}
            className="flex h-6 box-content items-center gap-2 px-3 py-1.5 dark:not-first:inset-shadow-[0_1px_var(--border)] dark:hover:bg-foreground/5">
            <ChangeFileName file={file} panel showDirectory={counts.get(fileName(file)) !== 1} />
            {changes?.files[index]?.path === file.path && <ChangeStats files={[changes.files[index]]} />}
            <span className={file.reason ? "max-w-1/2 truncate text-[13px] text-destructive" : "shrink-0 text-[13px] text-muted-foreground dark:text-foreground/75"}>
              {previewLabel(file, action)}
            </span>
          </TooltipTrigger>
        ))}
      </ul>
    </FileTooltips>
  );
}

export function EditPreviewDialog({ run, preview, busy, disabled, close, confirm }: {
  run: ConversationRun;
  preview: () => Promise<ChangePreviewFile[]>;
  busy: boolean;
  disabled: boolean;
  close: () => void;
  confirm: (action: "keep" | "undo") => void;
}) {
  const { changes, changeWarning } = run;
  const [files, setFiles] = useState<ChangePreviewFile[]>();
  const check = useEffectEvent(preview);
  useEffect(() => {
    let active = true;
    setFiles(undefined);
    if (changes?.state !== "applied" || changeWarning) return;
    void check().then((result) => {
      if (active) setFiles(result);
    }).catch((error) => {
      if (!active) return;
      setFiles([]);
      toast.error(userFacingError(error, "无法检查本轮文件更改。"));
    });
    return () => { active = false; };
  }, [changes, changeWarning]);

  const checking = changes?.state === "applied" && !changeWarning && !files;
  const unavailable = !files?.length || !!changeWarning || changes?.state !== "applied"
    || files.length !== changes.files.length || files.some((file, index) => file.path !== changes.files[index].path);
  const conflict = unavailable || files.some((file) => file.reason);
  const visible = unavailable ? changes?.files.map(({ path, kind }): ChangePreviewFile => ({
    path, operation: kind === "added" ? "delete" : "modify", reason: "无法回退",
  })) : files;
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <AlertDialogContent size="sm"
        overlayClassName="animate-none! bg-black/10 supports-backdrop-filter:backdrop-blur-none"
        className="corner-squircle flex max-h-[82dvh] w-[min(440px,calc(100vw_-_2rem))] max-w-none! animate-none! flex-col gap-3 overflow-hidden rounded-[var(--dialog-radius)] px-5 py-5 ring-0 [&_button]:transition-none">
        <AlertDialogHeader className="shrink-0 grid-cols-1 place-items-start gap-2 text-left">
          <AlertDialogTitle>是否回退本轮文件更改？</AlertDialogTitle>
          <AlertDialogDescription aria-live="polite" className="text-[13px] leading-5">
            {checking ? "正在检查文件…" : conflict
              ? <span className="text-destructive min-[320px]:whitespace-nowrap">无法安全回退，请选「不回退」继续。</span>
              : "「不回退」保留当前文件，「回退」仅撤销下列更改。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!checking && !!visible?.length && (
          <div className="corner-squircle max-h-64 min-h-9 overflow-y-auto overscroll-contain rounded-2xl bg-muted dark:bg-foreground/8">
            <PreviewFiles action="undo" files={visible} changes={changes} />
          </div>
        )}
        <AlertDialogFooter className="mx-0 mb-0 mt-1 flex! shrink-0 flex-row flex-wrap justify-end gap-2 border-0 bg-transparent p-0">
          <AlertDialogCancel disabled={busy} variant="ghost">取消</AlertDialogCancel>
          <AlertDialogAction disabled={busy || disabled || checking} variant="outline" onClick={() => confirm("keep")}>不回退</AlertDialogAction>
          <AlertDialogAction disabled={busy || disabled || conflict} onClick={() => confirm("undo")}>回退</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ChangePreviewDialog({ runId, action, preview, busy, close, confirm }: {
  runId: string;
  action: ChangeAction;
  preview: (runId: string, action: ChangeAction) => Promise<ChangePreviewFile[]>;
  busy: boolean;
  close: () => void;
  confirm: () => void;
}) {
  const [files, setFiles] = useState<ChangePreviewFile[]>();
  const [expanded, setExpanded] = useState<"files" | "help">();
  const filesId = useId();
  const helpId = useId();
  const closePreview = useEffectEvent(close);
  useEffect(() => {
    let active = true;
    setFiles(undefined);
    setExpanded(undefined);
    void preview(runId, action).then((result) => {
      if (!active) return;
      if (!result.length) throw new Error("本轮没有可操作的文件。");
      setFiles(result);
    }).catch((error) => {
      if (!active) return;
      toast.error(userFacingError(error, "无法检查本轮变更，请稍后重试。"));
      closePreview();
    });
    return () => { active = false; };
  }, [runId, action, preview]);

  const undo = action === "undo";
  const label = undo ? "撤销" : "重新应用";
  const blocked = files?.filter((file) => file.reason) ?? [];
  const conflict = blocked.length > 0;
  const visible = conflict ? blocked : files;
  const showFiles = visible?.length === 1 || expanded === "files";
  const allChanged = conflict && blocked.every((file) => file.contentChanged);
  const panel = conflict ? "help" : "files";
  const open = expanded === panel;
  const Chevron = open ? ChevronUp : ChevronRight;
  const title = conflict ? `无法${label}本轮更改` : `${label}本轮更改？`;

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) close(); }}>
      <AlertDialogContent
        size="sm"
        overlayClassName="animate-none! bg-black/10 supports-backdrop-filter:backdrop-blur-none"
        className="corner-squircle flex max-h-[min(82dvh,44rem)] w-[min(390px,calc(100vw_-_2rem))] max-w-none! animate-none! flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] p-0 ring-0 [&_button]:rounded-[var(--radius)] [&_button]:transition-none"
      >
        <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain px-[22px] pt-5">
          <AlertDialogHeader className="shrink-0 grid-cols-1 place-items-start gap-2.5 text-left">
            <AlertDialogTitle className="font-semibold leading-5">{title}</AlertDialogTitle>
            <AlertDialogDescription aria-live="polite" className="w-full text-pretty leading-[22px] wrap-anywhere">
              {!visible ? "正在检查文件…" : blocked.length > 1 ? (
                <>有 <button type="button" className="font-medium text-foreground underline underline-offset-3"
                  aria-expanded={showFiles} aria-controls={filesId}
                  onClick={() => setExpanded(expanded === "files" ? undefined : "files")}>
                  {blocked.length} 个文件
                </button> {allChanged ? `在${undo ? "本轮" : "撤销"}之后又有改动。` : "需要处理。"}</>
              ) : changeSummary(action, visible)}
              {conflict && (
                <span className="block">{allChanged && "为避免覆盖新内容，"}本次未更改任何文件。</span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div id={filesId} hidden={!showFiles}
            className="corner-squircle mt-3 max-h-54 min-h-9 overflow-y-auto overscroll-contain rounded-2xl bg-muted dark:bg-foreground/8">
            {showFiles && visible && <PreviewFiles action={action} files={visible} />}
          </div>
          {conflict && (
            <div id={helpId} hidden={expanded !== "help"}
              className="corner-squircle mt-3 space-y-2 rounded-2xl bg-muted p-3 text-[13px] leading-5 text-muted-foreground">
              {undo && blocked.some((file) => file.contentChanged) && (
                <p>如果后续对话也修改了{blocked.length === 1 ? "这个" : "这些"}文件，请从最近一次相关修改开始，逐轮撤销。</p>
              )}
              <p>可通过「审查」查看本轮更改，手动{undo ? "还原" : "应用"}需要的部分。</p>
            </div>
          )}
        </div>
        <AlertDialogFooter className="mx-0 mb-0 flex! shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-0 bg-transparent px-[22px] pt-[18px] pb-5">
          {visible && (conflict || visible.length > 1) && (
            <button type="button" className="mr-auto inline-flex h-8 items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
              aria-expanded={open} aria-controls={conflict ? helpId : filesId} onClick={() => setExpanded(open ? undefined : panel)}>
              <Chevron aria-hidden className="size-3.5" />
              {conflict ? "如何处理" : open ? "收起列表" : `查看 ${visible.length} 个文件`}
            </button>
          )}
          <div className="flex items-center gap-2">
            <AlertDialogCancel size="default" variant={conflict ? "default" : "outline"} className="px-4">
              {conflict ? "关闭" : "取消"}
            </AlertDialogCancel>
            {!conflict && (
              <AlertDialogAction disabled={busy || !files} onClick={confirm}>
                {undo ? "撤销更改" : "重新应用"}
              </AlertDialogAction>
            )}
          </div>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
