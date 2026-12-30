import type { WorkspaceFilePreview, WorkspaceFileRange } from "@omnibuddy/contracts";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import { FileOffice, FilePdf } from "./document-readers";
import { FileFindBar } from "./file-find-bar";
import { FileImage, FileMermaid } from "./file-image";
import { FileMedia } from "./file-media";
import { DocumentLoading, FilePreviewStatus, fileReadError, FileScrollArea } from "./file-panel-controls";
import { activeFileTab, closeFileTabs, refreshFiles, type FileBrowserProps, type FileFinder } from "./file-panel-state";
import { FileSource } from "./file-source";

const FileMarkdown = lazy(() => import("./file-markdown"));

export function FilePreview({ controls, scope, store, cwd, path, onOpenFinder, onCloseFinder }: FileBrowserProps & {
  cwd?: string;
  onOpenFinder: (mode: FileFinder["mode"]) => void;
  onCloseFinder: () => void;
  path: string;
}) {
  const [preview, setPreview] = useState<(WorkspaceFilePreview & { revision: number }) | null>();
  const { id, previewMode: mode, wrapLines: wrap, scroll, lines } = useStore(store, activeFileTab);
  const revision = useStore(store, (state) => state.previewRevision);
  const viewport = useRef<HTMLDivElement>(null);
  const finder = useStore(store, (state) => state.finder);
  const fontSize = useStore(store, (state) => state.fontSize);
  const readDocument = useCallback((range: WorkspaceFileRange) => controls.readDocumentRange(scope, path, range), [controls, scope, path]);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const svg = useMemo(() => preview?.kind === "text" && preview.format === "svg" && mode === "rendered"
    ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(preview.text) : undefined, [preview, mode]);

  useEffect(() => {
    let active = true;
    let dismissError: (() => void) | undefined;
    void controls.readPreview(scope, path).then((value) => {
      if (!active || store.getState().activeTabId !== id) return;
      if (value) {
        // A clipped diagram can look plausible while omitting edges or entire branches.
        const content = value.kind === "text" && value.format === "mermaid" && value.truncated
          ? { ...value, format: "text" as const } : value;
        setPreview({ ...content, revision });
        store.setState({
          ...(content.kind !== "text" && (content.kind !== "pdf" || store.getState().finder?.mode === "line") && { finder: undefined }),
          previewInfo: {
            path,
            kind: content.kind,
            ...(content.kind === "text" && { format: content.format }),
          },
        });
        return;
      }
      closeFileTabs(store, id, "missing");
      refreshFiles(store);
      toast.error("文件已移动或不存在", { description: path });
    }).catch((reason) => {
      if (!active || store.getState().activeTabId !== id) return;
      setPreview(null);
      store.setState({ previewInfo: undefined, finder: undefined });
      dismissError = fileReadError(store, "无法读取文件", path, reason);
    });
    return () => {
      active = false;
      dismissError?.();
    };
  }, [controls, scope, path, id, store, revision]);

  if (preview === undefined) return <FilePreviewStatus>正在读取…</FilePreviewStatus>;
  if (!preview) return null;
  if (preview.kind === "office" || preview.kind === "pdf") {
    const reader = { position: scroll, path, read: readDocument, store };
    return (
      <Suspense key={preview.revision} fallback={<DocumentLoading label={preview.kind === "pdf" ? "PDF" : "Office"} />}>
        {preview.kind === "pdf"
          ? <FilePdf {...reader} preview={preview} finder={finder} onCloseFinder={onCloseFinder} />
          : <FileOffice {...reader} preview={preview} />}
      </Suspense>
    );
  }
  if (preview.kind === "image") return <FileImage src={preview.dataUrl} name={name} position={scroll} />;
  if (preview.kind === "audio" || preview.kind === "video") {
    return <FileMedia key={preview.revision} preview={preview} position={scroll} path={path} controls={controls} scope={scope} store={store} />;
  }
  if (preview.kind !== "text") {
    const message = {
      empty: "文件为空",
      unsupported: "此文件格式暂不支持预览",
      "too-large": "文件过大，暂不支持预览",
    }[preview.kind];
    return <FilePreviewStatus>{message}</FilePreviewStatus>;
  }

  const { text, format, truncated } = preview;
  const rendered = mode === "rendered";
  const markdown = rendered && format === "markdown";
  return (
    <Suspense fallback={<DocumentLoading label="Markdown" />}>
      {finder && (
        <FileFindBar finder={finder} viewport={viewport} text={text} store={store} onOpen={onOpenFinder} onClose={onCloseFinder} />
      )}
      {svg ? (
        <FileImage src={svg} name={name} position={scroll} />
      ) : rendered && format === "mermaid" ? (
        <FileMermaid text={text} name={name} position={scroll} store={store} />
      ) : (
        <FileScrollArea key={mode} viewportRef={viewport} position={scroll} unwrapped={!markdown && !wrap}>
          {markdown
            ? <FileMarkdown text={text} path={path} cwd={cwd} store={store} fontSize={fontSize} />
            : <FileSource name={name} text={text} wrap={wrap} ranges={lines} fontSize={fontSize} />}
        </FileScrollArea>
      )}
      {truncated && (
        <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">文件较大，仅显示前 512 KiB 内的完整行</p>
      )}
    </Suspense>
  );
}
