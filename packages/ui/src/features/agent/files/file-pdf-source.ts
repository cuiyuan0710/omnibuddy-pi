import type { WorkspaceFilePreview, WorkspaceFileRange } from "@omnibuddy/contracts";
import { pdfjs } from "react-pdf";

export type PdfPreview = Extract<WorkspaceFilePreview, { kind: "pdf" }>;

function decode(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function pdfSource(
  preview: PdfPreview,
  read: (range: WorkspaceFileRange) => Promise<string>,
  onError: (reason: unknown) => void,
) {
  const data = decode(preview.data);
  const rangeChunkSize = data.length;
  if (rangeChunkSize === preview.size) return { data };

  const range = new pdfjs.PDFDataRangeTransport(preview.size, data, true);
  let aborted = false;
  range.abort = () => { aborted = true; };
  // PDF.js can coalesce adjacent chunks into a single request. Keep each
  // host call bounded and deliver one complete response to the range reader.
  range.requestDataRange = (begin, end) => {
    async function load() {
      const result = new Uint8Array(end - begin);
      for (let start = begin; start < end; start += rangeChunkSize) {
        if (aborted) return;
        const stop = Math.min(start + rangeChunkSize, end);
        const bytes = decode(await read({ version: preview.version, start, end: stop }));
        if (bytes.length !== stop - start) throw new Error("PDF 数据不完整，请重新读取");
        result.set(bytes, start - begin);
      }
      if (!aborted) range.onDataRange(begin, result);
    }
    void load().catch((reason) => { if (!aborted) onError(reason); });
  };
  return { range, rangeChunkSize, disableStream: true, disableAutoFetch: true };
}
