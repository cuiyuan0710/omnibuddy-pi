import type { AgentAttachment, AgentPrompt, PromptDelivery, QueuedPrompt } from "./prompt.js";
import type { AgentRunTerminalStatus } from "./agent.js";

/** Only summaries travel with the transcript. Hunk lines keep unified diff prefixes. */
export interface FileChangeSummary {
  path: string;
  kind: "added" | "modified";
  additions: number;
  deletions: number;
}

export interface FileChangeDiff extends FileChangeSummary {
  hunks: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[];
}

export type ChangeAction = "undo" | "redo";
export interface ChangePreviewFile {
  path: string;
  operation: "create" | "modify" | "delete";
  /** Present when this file blocks the entire operation. */
  reason?: string;
  /** The current contents differ from the expected version, regardless of who edited them. */
  contentChanged?: boolean;
}

export interface RunChanges {
  files: FileChangeSummary[];
  state: "applied" | "undone" | "review-only";
  /** External writes split the recorded patches. Summing them would misrepresent the net change. */
  discontinuous?: boolean;
}

export interface ConversationTool {
  type: "tool";
  id: string;
  name: string;
  server?: string;
  skill?: string;
  target?: string;
  input?: string;
  output?: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  children?: ConversationTool[];
  change?: FileChangeSummary;
}

export type ConversationPart =
  | { type: "text"; text: string; phase?: "commentary" | "final_answer" }
  | { type: "reasoning"; text: string }
  | ConversationTool;

/** One assistant response. Tool results stay at the position of the original call. */
export interface ConversationStep {
  parts: ConversationPart[];
  streaming: boolean;
}

export interface ConversationCompaction {
  /** Number of preceding assistant steps. Null during a live compaction before the prompt. */
  afterSteps: number | null;
  /** Absent while the summary is being generated. */
  result?: ContextCompactionResult;
}

/** User input delivered inside an existing run, in transcript order. */
export interface ConversationInput extends AgentPrompt {
  requestId?: string;
  mode?: PromptDelivery;
  skill?: string;
  deliveredAt: number;
  afterSteps: number;
  afterCompactions: number;
}

export interface ConversationRun {
  id: string;
  /** Live clients replace the previous run only after the host accepts this edit. */
  replacesRunId?: string;
  /** Correlate an accepted cloud turn even if the HTTP acknowledgement was lost. */
  requestId?: string;
  /** Last event included in a live snapshot of this run. */
  sequence?: number;
  prompt: string;
  /** Keep file bodies and image bytes out of UI snapshots. */
  attachments?: AgentAttachment[];
  skill?: string;
  startedAt: number;
  finishedAt?: number;
  status: "running" | AgentRunTerminalStatus;
  steps: ConversationStep[];
  inputs?: ConversationInput[];
  queue?: QueuedPrompt[];
  compactions?: ConversationCompaction[];
  changes?: RunChanges;
  changeWarning?: string;
}

export interface ContextCompactionResult {
  /** Native session entry ID, when available. */
  entryId?: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
}

/** A manual request can finish normally without producing a new summary. */
export type ManualCompactionResult = ContextCompactionResult
  | { skipped: "empty" | "already_compacted" | "too_short" };

/** An idle session can be compacted independently of any turn. */
export type ConversationHistoryItem =
  | ConversationRun
  | { type: "compaction"; result: ContextCompactionResult };

/** Model changes and manual compaction can update context outside a turn. */
export type ConversationEvent = { sessionId: string; hostId?: string; sequence?: number } & (
  | { type: "run"; runId: string; run: ConversationRun; undelivered?: QueuedPrompt[] }
  | { type: "queue"; runId: string; queue: QueuedPrompt[] }
  | { type: "step"; runId: string; index: number; step: ConversationStep }
  | { type: "change_state"; runId: string; state: RunChanges["state"] }
  | { type: "manual_compaction_start" }
  | { type: "context_changed"; runId?: string; compactions?: ConversationCompaction[]; manualCompaction?: ContextCompactionResult; compactionError?: string }
);
