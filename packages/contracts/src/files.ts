import type { FileChangeDiff, FileChangeSummary } from "./conversation.js";

/** A host-owned root. Paths below this root always use forward slashes. */
export type WorkspaceFileScope =
  | { kind: "project"; projectId: string; hostId?: string }
  | { kind: "daily"; sessionId: string };

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
}

export interface WorkspaceFileSearch {
  files: WorkspaceFileEntry[];
  hasMore: boolean;
}

export type WorkspaceGitStatus = "M" | "A" | "D" | "R" | "U" | "C" | "I";
export interface WorkspaceGitEntry {
  path: string;
  status: WorkspaceGitStatus;
}

export interface GitReviewRequest {
  source: "unstaged" | "staged";
  /** Omit to list summaries. Include both paths to preserve rename detection. */
  file?: { path: string; oldPath?: string; untracked?: boolean };
}

export interface GitReviewFile extends Omit<FileChangeSummary, "kind"> {
  kind: FileChangeSummary["kind"] | "untracked" | "deleted" | "renamed" | "conflict";
  oldPath?: string;
  preview?: "binary" | "too-large" | "protected" | "unavailable";
  /** Some untracked files exceed the summary scan budget. */
  countsMissing?: boolean;
  hunks?: FileChangeDiff["hunks"];
}

export interface GitReview {
  files: GitReviewFile[];
}

export interface WorkspaceSearchOptions {
  refresh?: boolean;
  changedOnly?: boolean;
  /** Complete a relative path. An empty query or a trailing slash lists the directory. */
  pathCompletion?: boolean;
}

export type WorkspaceFileChange =
  | { kind: "changed"; names: string[]; listingChanged: boolean }
  | { kind: "connection"; online: boolean }
  | { kind: "unavailable" };

export type WorkspaceFilePreview = { size: number } & (
  | { kind: "text"; format: "text" | "markdown" | "svg" | "mermaid"; text: string; truncated: boolean }
  | { kind: "image"; dataUrl: string }
  | { kind: "audio" | "video"; mime: string; version: string }
  /** Base64 of the entire document or its first chunk. The version pins subsequent reads. */
  | { kind: "pdf"; data: string; version: string }
  | { kind: "office"; format: "docx" | "doc" | "pptx" | "xlsx" | "xlsm" | "xls"; data: string; version: string }
  | { kind: "empty" | "unsupported" | "too-large" }
);

export interface WorkspaceFileRange {
  version: string;
  start: number;
  end: number;
}

export type WorkspaceMediaPreview = Extract<WorkspaceFilePreview, { kind: "audio" | "video" }>;

export interface WorkspaceFileControls {
  /** Use "" for the root. A missing directory or file returns null. */
  listDirectory(scope: WorkspaceFileScope, path: string): Promise<WorkspaceFileEntry[] | null>;
  readPreview(scope: WorkspaceFileScope, path: string): Promise<WorkspaceFilePreview | null>;
  /** Base64 bytes in [start, end), at most the size of the initial chunk. */
  readDocumentRange(scope: WorkspaceFileScope, path: string, range: WorkspaceFileRange): Promise<string>;
  /** Temporary, seekable source owned by the current viewer. */
  openMedia?(scope: WorkspaceFileScope, path: string, preview: WorkspaceMediaPreview): Promise<{ url: string; release(): void }>;
  searchFiles(scope: WorkspaceFileScope, query: string, options?: WorkspaceSearchOptions): Promise<WorkspaceFileSearch>;
  /** null when Git or the repository is unavailable. */
  gitStatus(scope: WorkspaceFileScope): Promise<WorkspaceGitEntry[] | null>;
  /** Read-only, scoped to this workspace. Null when there is no Git working tree. */
  gitReview(scope: WorkspaceFileScope, request: GitReviewRequest): Promise<GitReview | null>;
  /** Desktop-only. Never hand remote paths to the local file manager. */
  revealInFolder?(scope: WorkspaceFileScope, path: string): Promise<void>;
  /** Non-recursive. Empty names mean the host couldn't identify individual entries. */
  watchDirectory?(scope: WorkspaceFileScope, path: string, onChange: (change: WorkspaceFileChange) => void): () => void;
}
