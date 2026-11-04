import type {
  AgentRunStatus,
  AgentRunTerminalStatus,
} from "@omnibuddy/contracts";

/** Pure state rules shared by Agent hosts. */
export function isTerminalAgentRunStatus(
  status: AgentRunStatus,
): status is AgentRunTerminalStatus {
  return status === "completed"
    || status === "failed"
    || status === "cancelled"
    || status === "interrupted";
}

/** Enforces legal lifecycle transitions without depending on a host or provider. */
export function canTransitionAgentRun(
  current: AgentRunStatus,
  next: AgentRunStatus,
): boolean {
  if (current === "queued") {
    return next === "running" || isTerminalAgentRunStatus(next);
  }
  if (current === "running") {
    return isTerminalAgentRunStatus(next);
  }
  return false;
}
