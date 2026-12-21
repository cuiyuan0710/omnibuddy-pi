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

export interface ConversationRun {
  id: string;
  /** Correlate an accepted cloud turn even if the HTTP acknowledgement was lost. */
  requestId?: string;
  /** Last event included in a live snapshot of this run. */
  sequence?: number;
  prompt: string;
  skill?: string;
  startedAt: number;
  finishedAt?: number;
  status: "running" | AgentRunTerminalStatus;
  steps: ConversationStep[];
}

/** Send only the changing step during streaming, not the entire tool history. */
export type ConversationEvent = { sessionId: string; hostId?: string; runId: string; sequence?: number } & (
  | { type: "run"; run: ConversationRun }
  | { type: "step"; index: number; step: ConversationStep }
  | { type: "context_changed" }
);
