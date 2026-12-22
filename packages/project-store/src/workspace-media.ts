import type { WorkspaceFileRange, WorkspaceMediaPreview } from "@omnibuddy/contracts";

// Electron and the Web gateway both receive single HTTP byte ranges from the
// native player. Read only as fast as playback consumes the response.
export function mediaResponse(
  source: Pick<WorkspaceMediaPreview, "size" | "mime" | "version">,
  method: string,
  range: string | null | undefined,
  read: (range: WorkspaceFileRange) => Promise<string>,
  closed: () => boolean,
) {
  const { size, mime, version } = source;
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  let start = !match ? 0 : match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match?.[1] && match[2] ? Math.min(size, Number(match[2]) + 1) : size;
  if ((range && !match) || start >= end) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  }
  const headers = new Headers({
    "Content-Type": mime, "Content-Length": String(end - start), "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  });
  if (range) headers.set("Content-Range", "bytes " + start + "-" + (end - 1) + "/" + size);
  let cancelled = false;
  const body = method === "HEAD" ? null : new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed()) return controller.close();
      const stop = Math.min(start + 1024 * 1024, end);
      const data = await read({ start, end: stop, version });
      if (cancelled) return;
      if (closed()) return controller.close();
      const chunk = Buffer.from(data, "base64");
      if (chunk.length !== stop - start) throw new Error("媒体数据不完整");
      controller.enqueue(chunk);
      start = stop;
      if (start === end) controller.close();
    },
    cancel() { cancelled = true; },
  });
  return new Response(body, { status: range ? 206 : 200, headers });
}
