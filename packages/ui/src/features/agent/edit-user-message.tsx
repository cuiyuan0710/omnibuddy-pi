import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "zustand";
import {
  checkPromptFileLimits, promptImageType, type ConversationSummary, type ConversationRun,
  type TurnPrompt, type UiRuntime, type WorkspaceFileScope,
} from "@omnibuddy/contracts";
import { Button } from "@/components/ui/button";
import { userFacingError } from "@/lib/user-facing-error";
import { AttachmentPreview } from "./attachment-preview";
import { EditPreviewDialog } from "./change-preview-dialog";
import { CommandPrompt } from "./command-prompt";
import { PromptAttachments } from "./prompt-attachments";
import { parsePromptCommand } from "./prompt-commands";
import { promptDocument } from "./prompt-document";
import { createPromptUploads } from "./prompt-uploads";

export function EditUserMessage({ runtime, projectId, fileScope, conversation, run, imageInput, disabled, cancel, send }: {
  runtime: UiRuntime;
  projectId?: string;
  fileScope?: WorkspaceFileScope;
  conversation: ConversationSummary;
  run: ConversationRun;
  imageInput?: boolean;
  disabled: boolean;
  cancel: () => void;
  send: (message: TurnPrompt) => Promise<void>;
}) {
  const { id: sessionId, cwd, hostId } = conversation;
  const [value, setValue] = useState(() => promptDocument(run.prompt));
  const [retained, setRetained] = useState(run.attachments ?? []);
  const [uploads] = useState(createPromptUploads);
  const pending = useStore(uploads.items);
  const [preview, setPreview] = useState(0);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      uploads.remove();
    };
  }, [uploads]);

  const prompt = value.textContent.trim();
  const empty = !prompt && !retained.length && !pending.length;
  const blocked = disabled || busy || empty || prompt === "/";
  const needsDecision = run.changes?.state !== "undone" && (!!run.changes || !!run.changeWarning);
  useEffect(() => { if (!needsDecision) setPreview(0); }, [needsDecision]);

  async function submit(action?: "keep" | "undo") {
    if (sending.current || blocked) return;
    if (parsePromptCommand(prompt)) {
      toast.info("请在底部输入框使用对话命令。");
      return;
    }
    if (pending.some((item) => item.status !== "ready")) {
      toast.info("请等待附件上传完成，或移除上传失败的附件。");
      return;
    }
    if (imageInput === false && retained.some((file) => promptImageType(file.name))) {
      toast.info("当前模型不支持图片，请更换模型或移除图片。");
      return;
    }
    if (needsDecision && !action) {
      setPreview(1);
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const batch = uploads.take(imageInput);
      const attachments = [...retained, ...(batch?.attachments ?? [])];
      await send({
        prompt, attachments: attachments.length ? attachments : undefined,
        edit: { runId: run.id, files: action ?? "none" },
      });
      uploads.finish(true);
      cancel();
    } catch (error) {
      uploads.finish(false);
      if (!mounted.current) uploads.remove();
      toast.error("编辑重发失败", { description: userFacingError(error, "请检查会话和文件状态后重试。") });
      // Recheck after a race with a disk write. Never silently switch to keeping files.
      if (action === "undo") setPreview((version) => version + 1);
      else setPreview(0);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <div data-turn-start="" className="relative ml-auto w-full min-w-0 max-w-3xl [.is-assistant+&]:mt-4"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !preview && !busy) {
          event.stopPropagation();
          cancel();
        }
      }}>
      <div inert={busy}>
        <CommandPrompt inline runtime={runtime} projectId={projectId} hostId={hostId} cwd={cwd} fileScope={fileScope}
          placeholder="编辑消息" value={value} onChange={setValue} onSubmit={() => submit()} submitDisabled={blocked}
          onAddFiles={(files) => {
            if (!runtime.attachments) return toast.error("当前环境不支持上传附件。");
            try {
              const count = retained.length + uploads.items.getState().length + files.length;
              for (const file of files) checkPromptFileLimits(count, file.size, file.name);
            } catch (error) {
              toast.error(userFacingError(error, "无法添加附件。"));
              return;
            }
            uploads.add({ controls: runtime.attachments, session: { sessionId, cwd }, hostId }, files);
          }}
          attachments={<>
            {retained.length > 0 && <div className="flex w-full flex-wrap gap-1.5 px-4 pt-2">
              {retained.map((file) => (
                <div key={file.id} className="corner-squircle flex h-8 min-w-0 max-w-48 items-center gap-1 rounded-lg border bg-foreground/5 p-[3px] text-sm">
                  <AttachmentPreview file={file} attachments={runtime.attachments} conversation={conversation} />
                  <button type="button" aria-label={"移除 " + file.name} onClick={() => setRetained((list) => list.filter((item) => item.id !== file.id))}
                    className="corner-squircle grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/10">
                    <X aria-hidden className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>}
            <PromptAttachments uploads={uploads} />
          </>}>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" className="transition-none" onClick={cancel}>取消</Button>
            <Button type="submit" size="sm" className="transition-none" disabled={blocked}>{busy ? "发送中…" : "发送"}</Button>
          </div>
        </CommandPrompt>
      </div>
      {!!run.inputs?.length && <p className="mt-1 text-right text-xs text-muted-foreground">重新发送将一并移除本轮后续的引导和追问。</p>}
      {preview > 0 && needsDecision && <EditPreviewDialog key={preview} run={run} busy={busy} disabled={disabled}
        preview={() => runtime.conversations!.previewChanges(sessionId, cwd, run.id, "undo", hostId)}
        close={() => setPreview(0)} confirm={(action) => void submit(action)} />}
    </div>
  );
}
