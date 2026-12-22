import type { WorkspaceMediaPreview } from "@omnibuddy/contracts";
import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import { fileReadError } from "./file-panel-controls";
import type { FileBrowserProps, FileScrollPosition } from "./file-panel-state";

export function FileMedia({ preview, position, path, controls, scope, store }: FileBrowserProps & {
  preview: WorkspaceMediaPreview;
  position: FileScrollPosition;
  path: string;
}) {
  const { kind } = preview;
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState<unknown>();
  const attach = useCallback((media: HTMLMediaElement | null) => {
    if (!media) return;
    return () => {
      if (media.readyState) position.mediaTime = media.ended ? 0 : media.currentTime;
      media.pause();
    };
  }, [position]);
  useEffect(() => {
    let active = true;
    let release: (() => void) | undefined;
    async function load() {
      if (!controls.openMedia) throw new Error("当前宿主不支持播放媒体");
      const stream = await controls.openMedia(scope, path, preview);
      if (!active) return stream.release();
      release = stream.release;
      setSrc(stream.url);
    }
    void load().catch((reason) => { if (active) setError(reason); });
    return () => { active = false; release?.(); };
  }, [controls, path, scope, preview]);
  useEffect(() => {
    if (error) return fileReadError(store, "无法预览媒体", path, error);
  }, [error, store, path]);

  if (error) return null;
  if (!src) return <p className="m-auto text-xs text-muted-foreground tabular-nums">正在加载{kind === "audio" ? "音频" : "视频"}…</p>;
  const props = {
    src, ref: attach, controls: true, preload: "metadata", "aria-label": path,
    onLoadedMetadata: ({ currentTarget: media }: SyntheticEvent<HTMLMediaElement>) => {
      if (position.mediaTime && position.mediaTime < media.duration) media.currentTime = position.mediaTime;
    },
    onError: () => setError(new Error("无法读取媒体或当前设备不支持此编码，请检查文件后重试")),
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-3">
      {kind === "audio" ? <audio {...props} className="w-full max-w-xl" />
        : <video {...props} playsInline className="corner-squircle max-h-full w-full rounded-xl bg-black object-contain" />}
    </div>
  );
}
