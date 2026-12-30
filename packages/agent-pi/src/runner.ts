import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createAgentSession, SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { isAgentThinkingLevel } from "@omnibuddy/contracts";
import type {
  AgentEventEnvelope,
  AgentRunHandle,
  AgentRunner,
  AgentRunRequest,
  PreparedAttachments,
  AgentModelOption,
  AgentModelSelection,
  AgentModelSettings,
  ContextUsageInfo,
  ConversationForkPoint,
} from "@omnibuddy/contracts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
  findPiSessionFile, getPiSessionDirectory, listPiSessions, normalizeSessionCwd, removePiSession, type PiAgentHostOptions,
} from "./index.js";
import { createAgentModelRuntime } from "../model-settings.mjs";
import { createOmniResourceLoader } from "../resources.mjs";
import { compactPiSession, getPiContextUsage, manualCompactionPrepared, readPiRuns, startPiPrompt, trackedFileTools } from "./transcript.js";
import { forkPiSession, type ForkDestination } from "./session-fork.js";
import type { TurnChangeStore } from "@omnibuddy/turn-changes";

export type PiAgentOptionsResolver = (sessionId: string, cwd: string) => PiAgentHostOptions | Promise<PiAgentHostOptions>;

interface CachedPiSession {
  cwd: string;
  session: AgentSession;
}

interface PendingPiSession {
  cwd: string;
  promise: Promise<AgentSession>;
}

function storedSession(options: PiAgentHostOptions, id: string) {
  const file = findPiSessionFile(options, id);
  if (!file) throw new Error("会话不存在或与工作目录不匹配。");
  return {
    open(cached?: AgentSession) {
      if (cached?.sessionFile === file) return cached.sessionManager;
      const manager = SessionManager.open(file, getPiSessionDirectory(options), options.cwd);
      if (manager.getSessionId() !== id || manager.getHeader()?.cwd !== options.cwd) {
        throw new Error("会话不存在或与工作目录不匹配。");
      }
      return manager;
    },
  };
}

function hasMessages(manager: SessionManager) {
  return manager.getBranch().some((entry) => entry.type === "message");
}

/** A provider can disappear or route requests to another model. Prefer the explicit Pi choice. */
function recordedSelection(manager: SessionManager): AgentModelSelection | undefined {
  const branch = manager.getBranch().reverse();
  const model = branch.find((entry) => entry.type === "model_change") ?? manager.buildSessionContext().model;
  const level = branch.find((entry) => entry.type === "thinking_level_change")?.thinkingLevel ?? "off";
  if (!model || !isAgentThinkingLevel(level)) return;
  return { providerId: model.provider, modelId: model.modelId, thinkingLevel: level };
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

  constructor(
    private readonly resolveOptions: PiAgentOptionsResolver,
    private readonly prepareAttachments?: (request: AgentRunRequest, imageInput: boolean) => Promise<PreparedAttachments>,
    private readonly changes?: TurnChangeStore,
  ) {}

  /** Check ownership by header. Read the active branch without starting a new model or loading extensions. */
  async inspectSession(sessionId: string, cwd: string) {
    const stored = storedSession(await this.resolveOptions(sessionId, cwd), sessionId);
    const read = () => stored.open(this.sessions.get(sessionId)?.session);
    return {
      history: async () => readPiRuns(read().getBranch(), await this.changes?.list(sessionId, cwd)),
      selection: () => recordedSelection(read()),
      hasMessages: () => hasMessages(read()),
    };
  }

  async forkSession(sessionId: string, cwd: string, point: ConversationForkPoint, destination: ForkDestination) {
    if (this.deletingSessions.has(sessionId) || this.activeBySession.has(sessionId)) throw new Error("请等待当前任务结束后再新建对话。");
    this.activeBySession.set(sessionId, "fork");
    try {
      return await forkPiSession(await this.resolveOptions(sessionId, cwd), sessionId, point, destination);
    } finally {
      await this.releaseSession(sessionId, "fork");
    }
  }

  async listModels(cwd: string): Promise<AgentModelOption[]> {
    const options = await this.resolveOptions("", cwd);
    const runtime = await createAgentModelRuntime(options.agentDir);
    const providerNames = new Map(runtime.getProviders().map((provider) => [provider.id, provider.name || provider.id]));
    return runtime.getAvailableSnapshot().map((model) => ({
      providerId: model.provider,
      providerName: providerNames.get(model.provider) ?? model.provider,
      modelId: model.id,
      name: model.name,
      imageInput: model.input.includes("image"),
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
    if (this.activeBySession.get(sessionId) === "compact") throw new Error("请在上下文压缩完成后更换模型。");
    await session.setModel(model);
    session.setThinkingLevel(settings.thinkingLevel);
    // After a provider disappears Pi can already be running at the new level.
    // In that case setThinkingLevel is a no-op even if the branch still records the old one.
    if (options.persistEmptySessions && recordedSelection(session.sessionManager)?.thinkingLevel !== session.thinkingLevel) {
      session.sessionManager.appendThinkingLevelChange(session.thinkingLevel);
    }
  }

  async getContextUsage(sessionId: string, cwd: string): Promise<ContextUsageInfo | null> {
    return getPiContextUsage(await this.getSession(sessionId, cwd));
  }

  async compact(sessionId: string, cwd: string, instructions?: string, onStart?: () => void) {
    if (this.activeBySession.has(sessionId)) throw new Error("当前对话正在处理其他任务，请稍后再压缩。");
    this.activeBySession.set(sessionId, "compact");
    try {
      return await compactPiSession(await this.getSession(sessionId, cwd), instructions, onStart);
    } finally {
      await this.releaseSession(sessionId, "compact");
    }
  }

  private async releaseSession(sessionId: string, operation: string) {
    if (this.activeBySession.get(sessionId) !== operation) return;
    this.activeBySession.delete(sessionId);
    if (this.staleSessions.delete(sessionId)) {
      const session = this.sessions.get(sessionId)?.session;
      this.sessions.delete(sessionId);
      if (session) await this.disposeSession(session);
    }
  }

  async startTurn(
    request: AgentRunRequest,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle> {
    if (this.deletingSessions.has(request.sessionId)) {
      throw new Error(`Session ${request.sessionId} is being deleted.`);
    }
    if (this.activeBySession.has(request.sessionId)) {
      throw new Error("当前对话正在处理其他任务，请稍后再发送。");
    }

    const runId = randomUUID();
    this.activeBySession.set(request.sessionId, runId);
    let session: AgentSession;
    let pending: Awaited<ReturnType<typeof startPiPrompt>>;
    let sequence = 0;
    try {
      session = await this.getSession(request.sessionId, request.cwd);
      if (request.model) await this.setModelSettings(request.sessionId, request.cwd, request.model);
      const prepare = this.prepareAttachments;
      let prepared: PreparedAttachments | undefined;
      if (request.attachments?.length) {
        if (!prepare) throw new Error("当前环境不支持附件。");
        prepared = await prepare(request, !!session.model?.input.includes("image"));
      }
      this.sessionsByRun.set(runId, session);
      pending = await startPiPrompt(session, request, runId, () => this.abortRequested.has(runId), (payload) => {
        onEvent({ sessionId: request.sessionId, runId, sequence: ++sequence, payload });
      }, prepared, this.changes, prepare && ((input) =>
        prepare({ sessionId: request.sessionId, cwd: request.cwd, ...input }, !!session.model?.input.includes("image"))));
    } catch (error) {
      this.sessionsByRun.delete(runId);
      await this.releaseSession(request.sessionId, runId);
      throw error;
    }
    const completion = pending.completion
      .catch(() => "failed" as const)
      .finally(() => {
        this.abortRequested.delete(runId);
        this.sessionsByRun.delete(runId);
        return this.releaseSession(request.sessionId, runId);
      });

    return { runId, completion, updateQueue: pending.updateQueue };
  }

  async abort(runId: string): Promise<void> {
    const session = this.sessionsByRun.get(runId);
    if (!session) throw new Error(`Agent run ${runId} is not active.`);
    this.abortRequested.add(runId);
    // A tool can finish after cancellation and Pi will still poll its queues at turn_end.
    session.clearQueue();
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
      await this.changes?.remove(sessionId, cwd);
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
    let sessionManager: SessionManager;
    let includeDisabled: boolean;
    let initial: AgentModelSelection | undefined;
    if (options.persistEmptySessions) {
      sessionManager = storedSession(options, sessionId).open();
      // Pi resumes settings automatically only after the first message.
      const started = hasMessages(sessionManager);
      if (!started) initial = recordedSelection(sessionManager);
      includeDisabled = started || Boolean(initial);
    } else {
      const existing = (await listPiSessions(options)).find((session) => session.id === sessionId);
      sessionManager = existing
        ? SessionManager.open(existing.path, sessionDir, options.cwd)
        : SessionManager.create(options.cwd, sessionDir, { id: sessionId });
      includeDisabled = Boolean(existing);
    }
    process.env.PI_CODING_AGENT_DIR = options.resourcesDir ?? options.agentDir;
    const resources = await createOmniResourceLoader({
      cwd: options.cwd,
      agentDir: options.agentDir,
      resourcesDir: options.resourcesDir ?? options.agentDir,
      builtinSkillsDir: options.builtinSkillsDir,
      onManualCompactionPrepared: () => manualCompactionPrepared(sessionManager),
    });
    const modelRuntime = await createAgentModelRuntime(options.agentDir, { includeDisabled });
    const model = initial && modelRuntime.getModel(initial.providerId, initial.modelId);
    const { session } = await createAgentSession({
      cwd: options.cwd,
      agentDir: options.agentDir,
      sessionManager,
      ...resources,
      customTools: this.changes && trackedFileTools(sessionManager),
      modelRuntime,
      ...(model && initial ? { model, thinkingLevel: initial.thinkingLevel } : {}),
    });
    if (session.sessionId !== sessionId) {
      session.dispose();
      throw new Error(`Pi opened session ${session.sessionId} instead of ${sessionId}.`);
    }
    this.sessions.set(sessionId, { cwd: normalizedCwd, session });
    return session;
  }
}
