import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Writable } from "node:stream";
import type { WorkspaceFileRange, WorkspaceMediaPreview } from "@omnibuddy/contracts";
import { mediaResponse } from "@omnibuddy/project-store/workspace-media";

type Read = (range: WorkspaceFileRange) => Promise<string>;
const streams = new Map<string, { source: WorkspaceMediaPreview; read: Read; expires: NodeJS.Timeout }>();

// A browser's native player cannot send an RPC payload. Issue an opaque handle
// scoped to one already authorized file version, without putting paths in URLs.
export function registerMedia(source: WorkspaceMediaPreview, read: Read) {
  if (streams.size >= 64) release(streams.keys().next().value!);
  const id = randomUUID();
  const expires = setTimeout(() => release(id), 60 * 60 * 1000).unref();
  streams.set(id, { source, read, expires });
  return id;
}

function release(id: string) {
  clearTimeout(streams.get(id)?.expires);
  streams.delete(id);
}

export async function serveMedia(id: string, req: IncomingMessage, res: ServerResponse) {
  const stream = streams.get(id);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (!stream || req.headers["sec-fetch-site"] === "cross-site") {
    res.writeHead(404).end();
    return;
  }
  if (req.method === "DELETE") {
    // Only the temporary playback handle is released. No filesystem write.
    release(id);
    res.writeHead(204).end();
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  stream.expires.refresh();
  const response = mediaResponse(stream.source, req.method, req.headers.range, stream.read,
    () => res.destroyed || !streams.has(id));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return void res.end();
  try {
    await response.body.pipeTo(Writable.toWeb(res));
  } catch {
    // A seek cancels the previous range. Never append a JSON error to media.
    res.destroy();
  }
}
