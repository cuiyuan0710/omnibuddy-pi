import type { WorkspaceFilePreview, WorkspaceFileRange } from "@omnibuddy/contracts";
import type { FilePanelStore, FileScrollPosition } from "./file-panel-state";

export interface DocumentReaderProps {
  path: string;
  position: FileScrollPosition;
  read: (range: WorkspaceFileRange) => Promise<string>;
  store?: FilePanelStore;
}

export type OfficePreview = Extract<WorkspaceFilePreview, { kind: "office" }>;

export function decodeDocumentChunk(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Office parsers need a complete buffer. Use the same versioned range
// reads as PDF without accumulating a second copy of the entire base64 file.
export async function readOfficeDocument(
  { size, data, version }: OfficePreview,
  read: (range: WorkspaceFileRange) => Promise<string>,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  const first = decodeDocumentChunk(data);
  if (first.length === size) return first.buffer;
  if (!first.length || first.length > size) throw new Error("文档数据不完整，请刷新后重试");
  const bytes = new Uint8Array(size);
  bytes.set(first);
  for (let start = first.length; start < size; start += first.length) {
    signal.throwIfAborted();
    onProgress(Math.floor(100 * start / size));
    const end = Math.min(size, start + first.length);
    const chunk = decodeDocumentChunk(await read({ start, end, version }));
    if (chunk.length !== end - start) throw new Error("文档数据不完整，请刷新后重试");
    bytes.set(chunk, start);
  }
  signal.throwIfAborted();
  onProgress(100);
  return bytes.buffer;
}
