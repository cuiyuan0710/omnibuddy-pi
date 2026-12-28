import { lazy, memo, Suspense, useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import {
  ATTACHMENT_CHUNK_BYTES, promptImageType, type AgentAttachment, type AttachmentControls,
  type ConversationSummary, type WorkspaceFileRange,
} from "@omnibuddy/contracts";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { userFacingError } from "@/lib/user-facing-error";
import { decodeDocumentChunk, type OfficePreview } from "./files/file-document-source";
import type { PdfPreview } from "./files/file-pdf-source";
import { FileTypeIcon } from "./files/file-type-icon";
import { encodeChunk } from "./prompt-uploads";

const FilePdf = lazy(() => import("./files/file-pdf"));
const FileOffice = lazy(() => import("./files/file-office").then(({ FileOffice }) => ({ default: FileOffice })));
type Read = (start: number, end: number) => Promise<string>;

function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 ** 2) return Number((bytes / 1024).toFixed(1)) + " KB";
  return Number((bytes / 1024 ** 2).toFixed(1)) + " MB";
}

async function loadFile(name: string, size: number, read: Read, signal?: AbortSignal) {
  const parts: BlobPart[] = [];
  for (let start = 0; start < size; start += ATTACHMENT_CHUNK_BYTES) {
    signal?.throwIfAborted();
    const end = Math.min(size, start + ATTACHMENT_CHUNK_BYTES);
    const bytes = decodeDocumentChunk(await read(start, end));
    if (bytes.length !== end - start) throw new Error("附件内容不完整，请重试。");
    parts.push(bytes);
  }
  return new File(parts, name, { type: promptImageType(name) ?? "application/octet-stream" });
}

function AttachmentImage({ file, thumbnail = false }: { file: File; thumbnail?: boolean }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const source = URL.createObjectURL(file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);
  return <img src={url} alt="" draggable={false}
    onError={() => { if (!thumbnail) toast.error("无法预览图片", { description: file.name }); }}
    className={thumbnail ? "corner-squircle size-6 shrink-0 rounded-md object-cover" : "file-image-transparency mx-auto max-h-[70dvh] object-contain"} />;
}

function Preview({ name, size, local, read }: { name: string; size: number; local?: File; read: Read }) {
  const [preview, setPreview] = useState<File | PdfPreview | OfficePreview | string | null>();
  const [position] = useState(() => ({ top: 0, left: 0 }));
  const readRange = useCallback(({ start, end }: WorkspaceFileRange) => read(start, end), [read]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      if (promptImageType(name)) return local ?? loadFile(name, size, read, signal);
      const data = await read(0, Math.min(size, ATTACHMENT_CHUNK_BYTES));
      const format = name.split(".").pop()?.toLowerCase();
      if (format === "pdf") return { kind: "pdf" as const, data, size, version: name };
      if (format === "docx" || format === "doc" || format === "pptx" || format === "xls" || format === "xlsx" || format === "xlsm") {
        return { kind: "office", format, data, size, version: name } satisfies OfficePreview;
      }
      const truncated = size > ATTACHMENT_CHUNK_BYTES;
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(decodeDocumentChunk(data), { stream: truncated });
        if (!/[\x00-\x08\x0e-\x1f]/u.test(text)) return truncated ? text + "\n\n仅预览前 512 KB，下载后可查看完整文件。" : text;
      } catch { /* Binary or non-UTF-8 files are available for download. */ }
      return null;
    }
    void load().then((result) => {
      if (!signal.aborted) setPreview(result);
    }, (error) => {
      if (signal.aborted) return;
      toast.error("无法读取附件", { description: userFacingError(error, "请检查连接或文件是否仍然存在。") });
      setPreview(null);
    });
    return () => controller.abort();
  }, [name, size, local, read]);

  if (preview === undefined) return <div className="py-8 text-center text-muted-foreground">正在读取…</div>;
  if (preview === null) return <div className="py-8 text-center text-muted-foreground">此文件暂不支持预览，可下载原件查看。</div>;
  if (preview instanceof File) return <AttachmentImage file={preview} />;
  if (typeof preview === "string") return (
    <ScrollArea viewportClassName="h-auto max-h-[70dvh] overscroll-contain" contentProps={{ style: { minWidth: 0 } }}>
      <pre className="pr-3 text-sm wrap-anywhere whitespace-pre-wrap select-text">{preview}</pre>
    </ScrollArea>
  );
  return (
    <div className="flex h-[70dvh] min-h-0 flex-col overflow-hidden">
      <Suspense fallback={<div>正在读取…</div>}>
        {preview.kind === "pdf"
          ? <FilePdf preview={preview} path={name} position={position} read={readRange} onCloseFinder={() => {}} />
          : <FileOffice preview={preview} path={name} position={position} read={readRange} />}
      </Suspense>
    </div>
  );
}

export interface AttachmentAccess {
  attachments?: AttachmentControls;
  conversation?: ConversationSummary;
}

type AttachmentProps = AttachmentAccess & {
  file: AgentAttachment | File;
  local?: File;
  inList?: boolean;
};

export const AttachmentPreview = memo(function AttachmentPreview({ file, local, inList, attachments, conversation }: AttachmentProps) {
  const { name, size } = file;
  const [open, setOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const id = "id" in file ? file.id : undefined;
  const { id: sessionId, cwd, hostId } = conversation ?? {};
  const read = useCallback(async (offset: number, end: number) => {
    if (local) return encodeChunk(local.slice(offset, end));
    if (!sessionId || !cwd || !attachments || !id) throw new Error("请等消息发送完成后再试。");
    return attachments.read({ sessionId, cwd, id, offset, end }, hostId);
  }, [local, sessionId, cwd, hostId, attachments, id]);

  async function download() {
    if (downloading) return;
    setDownloading(true);
    try {
      const source = local ?? await loadFile(name, size, read);
      const link = document.createElement("a");
      link.download = name;
      link.href = URL.createObjectURL(source);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (error) {
      toast.error("附件下载失败", { description: userFacingError(error, "请检查连接或文件是否仍然存在。") });
    } finally { setDownloading(false); }
  }

  const downloadButton = (
    <button type="button" aria-label={"下载 " + name} title="下载原件" onClick={() => void download()}
      className="corner-squircle grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
      {downloading ? <span role="status" aria-label="下载中">…</span> : <Download aria-hidden className="size-3.5" />}
    </button>
  );
  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <Tooltip disabled={open} disableHoverablePopup>
          <TooltipTrigger render={<DialogTrigger type="button" />} aria-label={"预览 " + name}
            className="corner-squircle flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md text-left">
            {local && promptImageType(name) ? <AttachmentImage file={local} thumbnail /> : (
              <span className="grid size-6 shrink-0 place-items-center"><FileTypeIcon name={name} /></span>
            )}
            <span className="truncate">{name}</span>
            {inList && <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{fileSize(size)}</span>}
          </TooltipTrigger>
          <TooltipContent className="corner-squircle max-w-[min(90vw,32rem)] animate-none! wrap-anywhere">{name}</TooltipContent>
        </Tooltip>
        <DialogContent contentMotion="none" overlayClassName="animate-none!" className="corner-squircle flex max-h-[90dvh] flex-col gap-3 rounded-2xl sm:max-w-3xl">
          <div className="flex items-center gap-2 pr-8">
            <DialogTitle className="min-w-0 flex-1 truncate text-sm" title={name}>{name}</DialogTitle>
            <span className="text-xs text-muted-foreground">{fileSize(size)}</span>
            {downloadButton}
          </div>
          {open && <Preview name={name} size={size} local={local} read={read} />}
        </DialogContent>
      </Dialog>
      {!local && downloadButton}
    </>
  );
});
