import type {
  AgentEventEnvelope,
  AgentRunHandle,
  AgentRunner,
  AgentRunRequest,
} from "@omnibuddy/contracts";
import { canTransitionAgentRun } from "@omnibuddy/domain";

interface ActiveRun {
  reservation: symbol;
  runId?: string;
}

/** Adds per-session single-turn protection around a provider-neutral runner. */
export class AgentRuntime implements AgentRunner {
  private readonly activeBySession = new Map<string, ActiveRun>();
  private readonly sessionByRunId = new Map<string, string>();

  constructor(private readonly runner: AgentRunner) {}

  async startTurn(
    request: AgentRunRequest,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle> {
    if (this.activeBySession.has(request.sessionId)) {
      throw new Error(`Session ${request.sessionId} already has an active turn.`);
    }

    const reservation: ActiveRun = { reservation: Symbol(request.sessionId) };
    this.activeBySession.set(request.sessionId, reservation);

    let handle: AgentRunHandle;
    try {
      handle = await this.runner.startTurn(request, onEvent);
    } catch (error) {
      if (this.activeBySession.get(request.sessionId) === reservation) {
        this.activeBySession.delete(request.sessionId);
      }
      throw error;
    }

    if (this.activeBySession.get(request.sessionId) !== reservation) {
      throw new Error("Agent runtime reservation was replaced while starting a turn.");
    }

    reservation.runId = handle.runId;
    this.sessionByRunId.set(handle.runId, request.sessionId);

    const completion = handle.completion.then((status) => {
      if (!canTransitionAgentRun("running", status)) {
        throw new Error(`Agent run ${handle.runId} returned an invalid terminal status.`);
      }
      return status;
    }).finally(() => {
      if (this.activeBySession.get(request.sessionId) === reservation) {
        this.activeBySession.delete(request.sessionId);
      }
      this.sessionByRunId.delete(handle.runId);
    });

    return { runId: handle.runId, completion, updateQueue: (action) => handle.updateQueue(action) };
  }

  async abort(runId: string): Promise<void> {
    if (!this.sessionByRunId.has(runId)) {
      throw new Error(`Agent run ${runId} is not active.`);
    }
    await this.runner.abort(runId);
  }
}
