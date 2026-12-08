import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createAgentSession, SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import type {
  AgentEventEnvelope,
  AgentRunHandle,
  AgentRunner,
  AgentRunRequest,
  AgentRunTerminalStatus,
  AgentModelOption,
  AgentModelSelection,
  AgentModelSettings,
  ContextUsageInfo,
} from "@omnibuddy/contracts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getPiSessionDirectory, listPiSessions, normalizeSessionCwd, type PiAgentHostOptions } from "./index.js";
import { createAgentModelRuntime } from "../model-settings.mjs";

export type PiAgentOptionsResolver = (sessionId: string, cwd: string) => PiAgentHostOptions | Promise<PiAgentHostOptions>;

interface CachedPiSession {
  cwd: string;
  session: AgentSession;
}

/** Runs Pi SDK turns in the Node host while keeping sessions on disk between turns. */
export class PiAgentRunner implements AgentRunner {
  private readonly sessions = new Map<string, CachedPiSession>();
  private readonly activeBySession = new Map<string, string>();
  private readonly sessionsByRun = new Map<string, AgentSession>();
  private readonly abortRequested = new Set<string>();
  private readonly staleSessions = new Set<string>();

  constructor(private readonly resolveOptions: PiAgentOptionsResolver) {}

  async listModels(cwd: string): Promise<AgentModelOption[]> {
    const options = await this.resolveOptions("", cwd);
    const runtime = await createAgentModelRuntime(options.agentDir);
    const providerNames = new Map(runtime.getProviders().map((provider) => [provider.id, provider.name || provider.id]));
    return runtime.getAvailableSnapshot().map((model) => ({
      providerId: model.provider,
      providerName: providerNames.get(model.provider) ?? model.provider,
      modelId: model.id,
      name: model.name,
      supportedThinkingLevels: getSupportedThinkingLevels(model),
    }));
  }

  async getModelSettings(sessionId: string, cwd: string): Promise<AgentModelSettings | undefined> {
    const session = await this.getSession(sessionId, cwd);
    const model = session.model;
    return model ? { providerId: model.provider, modelId: model.id, thinkingLevel: session.thinkingLevel } : undefined;
  }

  async setModelSettings(sessionId: string, cwd: string, settings: AgentModelSelection): Promise<void> {
    const session = await this.getSession(sessionId, cwd);
    const options = await this.resolveOptions(sessionId, cwd);
    const runtime = await createAgentModelRuntime(options.agentDir);
    const model = runtime.getModel(settings.providerId, settings.modelId);
    if (!model) throw new Error("所选模型不可用，请检查模型配置和登录状态。");
    await session.setModel(model);
    session.setThinkingLevel(settings.thinkingLevel);
  }

  async getContextUsage(sessionId: string, cwd: string): Promise<ContextUsageInfo | null> {
    const usage = (await this.getSession(sessionId, cwd)).getContextUsage();
    return usage ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent } : null;
  }

  async startTurn(
    request: AgentRunRequest,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle> {
    if (this.activeBySession.has(request.sessionId)) {
      throw new Error(`Session ${request.sessionId} already has an active turn.`);
    }

    const runId = randomUUID();
    this.activeBySession.set(request.sessionId, runId);
    let session: AgentSession;
    try {
      session = await this.getSession(request.sessionId, request.cwd);
      if (request.model) await this.setModelSettings(request.sessionId, request.cwd, request.model);
    } catch (error) {
      if (this.activeBySession.get(request.sessionId) === runId) {
        this.activeBySession.delete(request.sessionId);
      }
      throw error;
    }
    this.sessionsByRun.set(runId, session);

    let sequence = 0;
    const unsubscribe = session.subscribe((payload) => {
      onEvent({ sessionId: request.sessionId, sequence: ++sequence, payload });
    });

    const completion = Promise.resolve()
      .then(() => session.prompt(request.prompt))
      .then<AgentRunTerminalStatus, AgentRunTerminalStatus>(
        () => this.abortRequested.has(runId) ? "cancelled" : "completed",
        () => "failed",
      )
      .finally(() => {
        unsubscribe();
        this.abortRequested.delete(runId);
        if (this.activeBySession.get(request.sessionId) === runId) {
          this.activeBySession.delete(request.sessionId);
        }
        this.sessionsByRun.delete(runId);
        if (this.staleSessions.delete(request.sessionId)) {
          this.sessions.get(request.sessionId)?.session.dispose();
          this.sessions.delete(request.sessionId);
        }
      });

    return { runId, completion };
  }

  async abort(runId: string): Promise<void> {
    const session = this.sessionsByRun.get(runId);
    if (!session) throw new Error(`Agent run ${runId} is not active.`);
    this.abortRequested.add(runId);
    await session.abort();
  }

  /** Dispose SDK resources when the owning Desktop or Worker host shuts down. */
  dispose(): void {
    for (const { session } of this.sessions.values()) session.dispose();
    this.sessions.clear();
    this.activeBySession.clear();
    this.sessionsByRun.clear();
    this.staleSessions.clear();
  }

  /** Apply changed provider credentials/config to sessions the next time they open. */
  invalidateModelSettings(): void {
    for (const [sessionId, cached] of this.sessions) {
      if (this.activeBySession.has(sessionId)) {
        this.staleSessions.add(sessionId);
      } else {
        cached.session.dispose();
        this.sessions.delete(sessionId);
      }
    }
  }

  private async getSession(sessionId: string, cwd: string): Promise<AgentSession> {
    const cached = this.sessions.get(sessionId);
    if (cached) {
      if (cached.cwd !== normalizeSessionCwd(cwd)) {
        throw new Error(`Pi session ${sessionId} is already bound to a different working directory.`);
      }
      return cached.session;
    }

    const options = await this.resolveOptions(sessionId, cwd);
    const normalizedCwd = normalizeSessionCwd(options.cwd);
    if (normalizedCwd !== normalizeSessionCwd(cwd)) {
      throw new Error("Pi Agent options must use the requested working directory.");
    }
    await Promise.all([
      mkdir(options.agentDir, { recursive: true }),
      mkdir(getPiSessionDirectory(options), { recursive: true }),
    ]);

    const sessionDir = getPiSessionDirectory(options);
    const existing = (await listPiSessions(options)).find((session) => session.id === sessionId);
    const sessionManager = existing
      ? SessionManager.open(existing.path, sessionDir, options.cwd)
      : SessionManager.create(options.cwd, sessionDir, { id: sessionId });
    const { session } = await createAgentSession({
      cwd: options.cwd,
      agentDir: options.agentDir,
      sessionManager,
      modelRuntime: await createAgentModelRuntime(options.agentDir, { includeDisabled: Boolean(existing) }),
    });
    if (session.sessionId !== sessionId) {
      session.dispose();
      throw new Error(`Pi opened session ${session.sessionId} instead of ${sessionId}.`);
    }
    this.sessions.set(sessionId, { cwd: normalizedCwd, session });
    return session;
  }
}
