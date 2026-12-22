import { ipcMain, protocol, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import type { WorkspaceFileRange, WorkspaceMediaPreview } from "@omnibuddy/contracts";
import { mediaResponse } from "@omnibuddy/project-store/workspace-media";
import { FILE_MEDIA_CLOSE_CHANNEL } from "../shared/ipc";

type Source = Pick<WorkspaceMediaPreview, "size" | "mime" | "version">;
type Read = (range: WorkspaceFileRange) => Promise<string>;
const streams = new Map<string, { owner: WebContents; source: Source; read: Read; close: () => void }>();

// The media element receives only a short-lived URL. Every seek uses the same
// workspace checks and versioned reads as the original preview.
export function openMediaStream(owner: WebContents, source: Source, read: Read) {
  if (!Number.isSafeInteger(source?.size) || source.size <= 0 || typeof source.version !== "string"
    || !/^(audio|video)\/[a-z0-9.+-]+$/.test(source.mime)) throw new Error("媒体信息无效");
  const url = "omnibuddy-media://viewer/" + randomUUID();
  function close() {
    streams.delete(url);
    owner.off("destroyed", close);
    owner.off("did-start-loading", close);
  }
  streams.set(url, { owner, source, read, close });
  owner.once("destroyed", close);
  owner.once("did-start-loading", close);
  return url;
}

export function registerMediaProtocol() {
  ipcMain.on(FILE_MEDIA_CLOSE_CHANNEL, (event, url: string) => {
    const stream = streams.get(url);
    if (stream?.owner === event.sender) stream.close();
  });
  protocol.handle("omnibuddy-media", (request) => {
    const stream = streams.get(request.url);
    if (!stream || !["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 404 });
    return mediaResponse(stream.source, request.method, request.headers.get("range"), stream.read,
      () => !streams.has(request.url) || request.signal.aborted);
  });
}
