/** Lifecycle state for a single Agent turn. */
export type AgentRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

/** Terminal state returned when an Agent turn completes. */
export type AgentRunTerminalStatus = Extract<
  AgentRunStatus,
  "completed" | "failed" | "cancelled" | "interrupted"
>;

/** Provider-neutral request for one turn in an existing Agent session. */
export interface AgentRunRequest {
  sessionId: string;
  requestId: string;
  prompt: string;
}

/** Opaque event envelope; payload preserves the provider's full event shape. */
export interface AgentEventEnvelope {
  sessionId: string;
  sequence?: number;
  sdkVersion?: string;
  payload: unknown;
}

/** Handle returned as soon as a provider has accepted a turn. */
export interface AgentRunHandle {
  runId: string;
  completion: Promise<AgentRunTerminalStatus>;
}

/** Common execution boundary implemented by local and remote Agent adapters. */
export interface AgentRunner {
  startTurn(
    request: AgentRunRequest,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle>;
  abort(runId: string): Promise<void>;
}
