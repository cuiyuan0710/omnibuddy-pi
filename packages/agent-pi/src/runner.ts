import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createAgentSession, SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import type {
  AgentEventEnvelope,
  AgentRunHandle,
  AgentRunner,
  AgentRunRequest,
  AgentModelOption,
  AgentModelSelection,
  AgentModelSettings,
  ContextUsageInfo,
} from "@omnibuddy/contracts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getPiSessionDirectory, listPiSessions, normalizeSessionCwd, removePiSession, type PiAgentHostOptions } from "./index.js";
import { createAgentModelRuntime } from "../model-settings.mjs";
import { createOmniResourceLoader } from "../resources.mjs";
import { runPiPrompt } from "./transcript.js";

export type PiAgentOptionsResolver = (sessionId: string, cwd: string) => PiAgentHostOptions | Promise<PiAgentHostOptions>;

interface CachedPiSession {
  cwd: string;
  session: AgentSession;
}

interface PendingPiSession {
  cwd: string;
  promise: Promise<AgentSession>;
}

/** Runs Pi SDK turns in the Node host while keeping sessions on disk between turns. */
export class PiAgentRunner implements AgentRunner {
  private readonly sessions = new Map<string, CachedPiSession>();
  private readonly pendingSessions = new Map<string, PendingPiSession>();
  private readonly activeBySession = new Map<string, string>();
  private readonly sessionsByRun = new Map<string, AgentSession>();
  private readonly abortRequested = new Set<string>();
  private readonly staleSessions = new Set<string>();
  private readonly deletingSessions = new Set<string>();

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
    if (this.deletingSessions.has(request.sessionId)) {
      throw new Error(`Session ${request.sessionId} is being deleted.`);
    }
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
    const completion = runPiPrompt(session, request.prompt, runId, () => this.abortRequested.has(runId), (payload) => {
      onEvent({ sessionId: request.sessionId, runId, sequence: ++sequence, payload });
    })
      .catch(() => "failed" as const)
      .finally(() => {
        this.abortRequested.delete(runId);
        if (this.activeBySession.get(request.sessionId) === runId) {
          this.activeBySession.delete(request.sessionId);
        }
        this.sessionsByRun.delete(runId);
        if (this.staleSessions.delete(request.sessionId)) {
          const staleSession = this.sessions.get(request.sessionId)?.session;
          this.sessions.delete(request.sessionId);
          return staleSession ? this.disposeSession(staleSession) : undefined;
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

  async removeSession(sessionId: string, cwd: string): Promise<void> {
    if (this.activeBySession.has(sessionId)) throw new Error("正在运行的对话不能删除。");
    if (this.deletingSessions.has(sessionId)) throw new Error("对话正在删除。");
    this.deletingSessions.add(sessionId);
    try {
      const pending = this.pendingSessions.get(sessionId);
      if (pending) await pending.promise.catch(() => undefined);
      if (this.activeBySession.has(sessionId)) throw new Error("正在运行的对话不能删除。");

      const cached = this.sessions.get(sessionId);
      if (cached && cached.cwd !== normalizeSessionCwd(cwd)) {
        throw new Error(`Pi session ${sessionId} is already bound to a different working directory.`);
      }
      const options = await this.resolveOptions(sessionId, cwd);
      this.sessions.delete(sessionId);
      if (cached) await this.disposeSession(cached.session);
      await removePiSession(options, sessionId);
    } finally {
      this.deletingSessions.delete(sessionId);
    }
  }

  /** Dispose SDK resources when the owning Desktop or Worker host shuts down. */
  async dispose(): Promise<void> {
    const sessions = [...this.sessions.values()].map(({ session }) => session);
    this.sessions.clear();
    this.activeBySession.clear();
    this.sessionsByRun.clear();
    this.staleSessions.clear();
    await Promise.all(sessions.map((session) => this.disposeSession(session)));
  }

  /** Apply changed provider credentials/config to sessions the next time they open. */
  invalidateModelSettings(): Promise<void> {
    return this.invalidateResources();
  }

  /** Apply host resource changes on the next turn, including sessions still opening. */
  async invalidateResources(): Promise<void> {
    await Promise.allSettled([...this.pendingSessions.values()].map(({ promise }) => promise));
    const sessionsToDispose: AgentSession[] = [];
    for (const [sessionId, cached] of this.sessions) {
      if (this.activeBySession.has(sessionId)) {
        this.staleSessions.add(sessionId);
      } else {
        this.sessions.delete(sessionId);
        sessionsToDispose.push(cached.session);
      }
    }
    await Promise.all(sessionsToDispose.map((session) => this.disposeSession(session)));
  }

  private async disposeSession(session: AgentSession): Promise<void> {
    try {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } catch {
      // A failed extension shutdown must not prevent SDK disposal.
    } finally {
      session.dispose();
    }
  }

  private async getSession(sessionId: string, cwd: string): Promise<AgentSession> {
    if (this.deletingSessions.has(sessionId)) throw new Error("对话正在删除。");
    const normalizedCwd = normalizeSessionCwd(cwd);
    const cached = this.sessions.get(sessionId);
    if (cached) {
      if (cached.cwd !== normalizedCwd) {
        throw new Error(`Pi session ${sessionId} is already bound to a different working directory.`);
      }
      return cached.session;
    }

    const pending = this.pendingSessions.get(sessionId);
    if (pending) {
      if (pending.cwd !== normalizedCwd) {
        throw new Error(`Pi session ${sessionId} is already bound to a different working directory.`);
      }
      return pending.promise;
    }

    const promise = this.initializeSession(sessionId, cwd);
    const initialization = { cwd: normalizedCwd, promise };
    this.pendingSessions.set(sessionId, initialization);
    try {
      return await promise;
    } finally {
      if (this.pendingSessions.get(sessionId) === initialization) {
        this.pendingSessions.delete(sessionId);
      }
    }
  }

  private async initializeSession(sessionId: string, cwd: string): Promise<AgentSession> {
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
    process.env.PI_CODING_AGENT_DIR = options.resourcesDir ?? options.agentDir;
    const resources = await createOmniResourceLoader({
      cwd: options.cwd,
      agentDir: options.agentDir,
      resourcesDir: options.resourcesDir ?? options.agentDir,
      builtinSkillsDir: options.builtinSkillsDir,
    });
    const { session } = await createAgentSession({
      cwd: options.cwd,
      agentDir: options.agentDir,
      sessionManager,
      ...resources,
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
