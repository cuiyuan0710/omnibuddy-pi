import type { AgentAttachment } from "./prompt.js";
import type { AgentRunTerminalStatus } from "./agent.js";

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

export interface ConversationRun {
  id: string;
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
  compactions?: ConversationCompaction[];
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
  | { type: "run"; runId: string; run: ConversationRun }
  | { type: "step"; runId: string; index: number; step: ConversationStep }
  | { type: "manual_compaction_start" }
  | { type: "context_changed"; runId?: string; compactions?: ConversationCompaction[]; manualCompaction?: ContextCompactionResult; compactionError?: string }
);
