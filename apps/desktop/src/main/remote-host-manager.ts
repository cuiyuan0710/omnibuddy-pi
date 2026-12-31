import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { app, safeStorage } from "electron";
import { appConfig } from "../../../../app.config.js";
import type { Client, ClientChannel } from "ssh2";
import {
  isHostKeyVerificationRequired,
  serializeKnownHostEntry,
  verifyHostKeyFile,
  type PendingHostKey,
} from "./ssh/host-key-verifier.js";
import type {
  AgentEventEnvelope,
  AgentRunHandle,
  AttachmentControls,
  AttachmentDraft,
  AgentRunRequest,
  AgentModelOption,
  AgentModelSelection,
  AgentModelSettings,
  ManualCompactionResult,
  ContextUsageInfo,
  AgentRunTerminalStatus,
  BuiltinModelLimitsPatch,
  ConversationForkPoint,
  ConversationHistoryItem,
  ConversationSummary,
  ChangeAction,
  ChangePreviewFile,
  FileChangeDiff,
  GitReview,
  GitReviewRequest,
  RunChanges,
  ConversationUpdate,
  ModelApiOption,
  ModelProviderInput,
  ModelProviderSettings,
  ModelSettingsControls,
  ModelUpstreamModelsInput,
  AgentMcpConfigView,
  AgentResourceSettingsControls,
  AgentSkillsList,
  AgentToolSettings,
  RemoteHostInput,
  RemoteHostSummary,
  RemoteRuntimeStatus,
  RemoteRuntimeInstallProgress,
  RemoteWorkspaceSummary,
  WorkspaceFileChange,
  WorkspaceFileEntry,
  WorkspaceFilePreview,
  WorkspaceFileSearch,
  WorkspaceFileRange,
  WorkspaceGitEntry,
  WorkspaceSearchOptions,
} from "@omnibuddy/contracts";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const REMOTE_USER_WORKER_COMMAND = "$HOME/.omnibuddy/current/bin/omnibuddy-worker";
const REMOTE_SYSTEM_WORKER_COMMAND = "/usr/local/bin/omnibuddy-worker";
const REMOTE_WORKER_COMMAND = `if [ -x "${REMOTE_USER_WORKER_COMMAND}" ]; then exec "${REMOTE_USER_WORKER_COMMAND}"; elif [ -x "${REMOTE_SYSTEM_WORKER_COMMAND}" ]; then exec "${REMOTE_SYSTEM_WORKER_COMMAND}"; else printf 'OmniBuddy remote worker is not installed.\\n' >&2; exit 127; fi`;
const REMOTE_RUNTIME_PROBE_COMMAND = `if [ -x "${REMOTE_USER_WORKER_COMMAND}" ]; then "${REMOTE_USER_WORKER_COMMAND}" --version; elif [ -x "${REMOTE_SYSTEM_WORKER_COMMAND}" ]; then "${REMOTE_SYSTEM_WORKER_COMMAND}" --version; else printf 'missing\\n'; fi`;
const REMOTE_RUNTIME_REQUIRED_VERSION = appConfig.remoteRuntimeVersion;
const REMOTE_RUNTIME_BUNDLE_NAME = `omnibuddy-remote-runtime-linux-${process.arch}-${REMOTE_RUNTIME_REQUIRED_VERSION}.tar.gz`;
const WORKER_REQUEST_TIMEOUT_MS = 30_000;
const PROMPT_ACCEPTANCE_TIMEOUT_MS = 60_000;
const REMOTE_RUNTIME_INSTALL_TIMEOUT_MS = 10 * 60_000;

interface RemoteResourceSettingsControls extends Omit<AgentResourceSettingsControls, "listSkills" | "setSkillEnabled"> {
  listSkills(projectCwd?: string): Promise<AgentSkillsList>;
  setSkillEnabled(skillId: string, enabled: boolean, projectCwd?: string): Promise<void>;
}

interface StoredHost {
  id: string;
  label: string;
  sshTarget: string;
  port: number;
  authMethod: "key" | "password";
  username: string;
  passwordEncrypted?: string;
  clientPublicKey?: string;
}

interface WorkerMessage {
  type?: string;
  promptAttachments?: boolean;
  editLastTurn?: boolean;
  id?: string;
  ok?: boolean;
  error?: string;
  result?: unknown;
  runId?: string;
  sessionId?: string;
  sequence?: number;
  payload?: unknown;
}

interface RuntimeState {
  status: RemoteRuntimeStatus;
  version?: string;
  error?: string;
}

interface PendingRequest {
  timer: ReturnType<typeof setTimeout>;
  onStart?: () => void;
  resolve(value: WorkerMessage): void;
  reject(error: Error): void;
}

interface PendingPrompt {
  accepted: boolean;
  acceptanceTimer: ReturnType<typeof setTimeout>;
  accept(value: WorkerMessage): void;
  reject(error: Error): void;
  complete(status: AgentRunTerminalStatus): void;
}

/** Owns saved direct container endpoints, local client keys and live worker SSH sessions. */
export class RemoteHostManager {
  private readonly hosts = new Map<string, StoredHost>();
  private readonly connecting = new Map<string, Promise<RemoteHostSummary>>();
  private readonly hostOperations = new Map<string, Promise<void>>();
  private readonly connectionAbortControllers = new Map<string, AbortController>();
  private readonly pendingHostKeys = new Map<string, PendingHostKey>();
  private readonly workers = new Map<string, RemoteWorkerClient>();
  private readonly connectionListeners = new Set<(hostId: string, online: boolean) => void>();
  private readonly statusErrors = new Map<string, string>();
  private readonly runtimeStates = new Map<string, RuntimeState>();

  private constructor(
    private readonly hostsFilePath: string,
    private readonly keysRoot: string,
  ) {}

  static async create(hostsFilePath: string, keysRoot: string): Promise<RemoteHostManager> {
    const manager = new RemoteHostManager(hostsFilePath, keysRoot);
    await mkdir(keysRoot, { recursive: true });
    try {
      const parsed = JSON.parse(await readFile(hostsFilePath, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        for (const value of parsed) {
          const host = parseStoredHost(value);
          if (!host) continue;
          manager.hosts.set(host.id, host);
          if (host.authMethod === "password") continue;
          try {
            host.clientPublicKey = await manager.ensureClientKey(join(keysRoot, host.id, "id_ed25519"), host.id);
          } catch (error) {
            manager.statusErrors.set(host.id, errorMessage(error));
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return manager;
  }

  async list(): Promise<RemoteHostSummary[]> {
    return [...this.hosts.values()].map((host) => this.toSummary(host));
  }

  async add(input: RemoteHostInput): Promise<RemoteHostSummary> {
    const label = requiredText(input.label, "主机名称", 80);
    const sshTarget = workerSshHost(requiredText(input.sshTarget, "容器地址", 120));
    validateSshTarget(sshTarget);
    const port = validPort(input.port);
    const username = requiredSshUsername(input.username);
    const authMethod = input.authMethod === "password" ? "password" : input.authMethod === "key" ? "key" : undefined;
    if (!authMethod) throw new Error("请选择 SSH 登录方式。");
    if ([...this.hosts.values()].some((host) => host.sshTarget === sshTarget && host.port === port)) {
      throw new Error("这个容器地址和端口已经添加。");
    }

    const host: StoredHost = { id: randomUUID(), label, sshTarget, port, authMethod, username };
    if (authMethod === "password") {
      const password = requiredSecret(input.password, "SSH 密码", 4096);
      if (username === "omnibuddy" && password.includes(":")) throw new Error("随附容器的 SSH 密码不能包含冒号（:）。");
      if (!hasSecurePasswordStorage()) throw new Error("系统安全存储不可用或加密等级不足，无法安全保存 SSH 密码。");
      host.passwordEncrypted = safeStorage.encryptString(password).toString("base64");
    }
    try {
      if (authMethod === "key") {
        host.clientPublicKey = await this.ensureClientKey(join(this.keysRoot, host.id, "id_ed25519"), host.id);
      }
      this.hosts.set(host.id, host);
      await this.persist();
    } catch (error) {
      this.hosts.delete(host.id);
      throw error;
    }
    return this.toSummary(host);
  }

  async getClientPublicKey(hostId: string): Promise<string> {
    const host = this.requireHost(hostId);
    if (host.authMethod !== "key") throw new Error("此主机使用用户名和密码登录，不需要客户端公钥。");
    host.clientPublicKey = await this.ensureClientKey(join(this.keysRoot, host.id, "id_ed25519"), host.id);
    return host.clientPublicKey;
  }

  async remove(hostId: string): Promise<void> {
    const host = this.requireHost(hostId);
    await this.disconnect(hostId);
    this.hosts.delete(hostId);
    this.statusErrors.delete(hostId);
    this.pendingHostKeys.delete(hostId);
    await this.persist();
    const keyDirectory = resolve(this.keysRoot, host.id);
    const relativeKeyDirectory = relative(resolve(this.keysRoot), keyDirectory);
    if (!relativeKeyDirectory || relativeKeyDirectory.startsWith("..") || isAbsolute(relativeKeyDirectory)) {
      throw new Error("拒绝删除 SSH 密钥目录之外的路径。");
    }
    await rm(keyDirectory, { recursive: true, force: true });
  }

  async connect(hostId: string): Promise<RemoteHostSummary> {
    const existing = this.workers.get(hostId);
    if (existing?.isAlive) return this.toSummary(this.requireHost(hostId));
    const current = this.connecting.get(hostId);
    if (current) return current;

    const host = this.requireHost(hostId);
    const controller = new AbortController();
    this.connectionAbortControllers.set(hostId, controller);
    const operation = this.serializeHostOperation(hostId, async () => {
      try {
        await this.connectDirect(host, controller.signal);
      } catch (error) {
        if (!isHostKeyVerificationRequired(error)) throw error;
        this.recordPendingHostKey(hostId, error.verification);
        this.runtimeStates.set(hostId, { status: "unknown" });
        this.statusErrors.delete(hostId);
      } finally {
        if (this.connectionAbortControllers.get(hostId) === controller) this.connectionAbortControllers.delete(hostId);
        this.connecting.delete(hostId);
      }
    }).then(() => this.toSummary(host));
    this.connecting.set(hostId, operation);
    return operation;
  }

  /** Persist only the exact host key the user explicitly approved by fingerprint. */
  async trustHostKey(hostId: string, fingerprint: string): Promise<RemoteHostSummary> {
    return this.serializeHostOperation(hostId, async () => {
      const host = this.requireHost(hostId);
      const pending = this.pendingHostKeys.get(hostId);
      if (!pending || pending.fingerprint !== fingerprint) {
        throw new Error("SSH 主机指纹已过期，请重新检查主机后再确认。");
      }

      const knownHostsFile = join(this.keysRoot, host.id, "known_hosts");
      const hostKeyAlias = `omnibuddy-${host.id}`;
      const knownHostLine = serializeKnownHostEntry(hostKeyAlias, pending.key);
      await mkdir(dirname(knownHostsFile), { recursive: true, mode: 0o700 });

      if (pending.changed) {
        const temporaryPath = `${knownHostsFile}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporaryPath, knownHostLine, { encoding: "utf8", mode: 0o600, flag: "wx" });
          await rename(temporaryPath, knownHostsFile);
        } finally {
          await rm(temporaryPath, { force: true }).catch(() => undefined);
        }
      } else {
        try {
          await writeFile(knownHostsFile, knownHostLine, { encoding: "utf8", mode: 0o600, flag: "wx" });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const existing = await readFile(knownHostsFile, "utf8");
          if (existing.trim()) {
            await verifyHostKeyFile(knownHostsFile, hostKeyAlias, pending.key);
          } else {
            const temporaryPath = `${knownHostsFile}.${randomUUID()}.tmp`;
            try {
              await writeFile(temporaryPath, knownHostLine, { encoding: "utf8", mode: 0o600, flag: "wx" });
              await rename(temporaryPath, knownHostsFile);
            } finally {
              await rm(temporaryPath, { force: true }).catch(() => undefined);
            }
          }
        }
      }

      this.pendingHostKeys.delete(hostId);
      this.statusErrors.delete(hostId);
      this.runtimeStates.set(hostId, { status: "unknown" });
      return this.toSummary(host);
    });
  }

  /** Probe the remote SSH endpoint without starting a worker session. */
  async inspect(hostId: string): Promise<RemoteHostSummary> {
    return this.serializeHostOperation(hostId, async () => {
      const host = this.requireHost(hostId);
      try {
        const state = await this.inspectRuntime(host);
        this.pendingHostKeys.delete(host.id);
        this.runtimeStates.set(host.id, state);
        if (state.status !== "error") this.statusErrors.delete(host.id);
        return this.toSummary(host);
      } catch (error) {
        if (isHostKeyVerificationRequired(error)) {
          this.recordPendingHostKey(host.id, error.verification);
          this.runtimeStates.set(host.id, { status: "unknown" });
          this.statusErrors.delete(host.id);
          return this.toSummary(host);
        }
        const message = errorMessage(error);
        this.runtimeStates.set(host.id, { status: "error", error: message });
        this.statusErrors.set(host.id, message);
        return this.toSummary(host);
      }
    });
  }

  /** Install or upgrade the remote runtime when a packaged bundle is available. */
  async installOrUpgrade(hostId: string, onProgress?: (progress: RemoteRuntimeInstallProgress) => void): Promise<RemoteHostSummary> {
    return this.serializeHostOperation(hostId, () => this.installOrUpgradeDirect(hostId, onProgress));
  }

  private async installOrUpgradeDirect(hostId: string, onProgress?: (progress: RemoteRuntimeInstallProgress) => void): Promise<RemoteHostSummary> {
    const host = this.requireHost(hostId);
    const reportProgress = (progress: RemoteRuntimeInstallProgress) => onProgress?.(progress);
    reportProgress({ stage: "checking", detail: "正在检查远端环境" });
    const activeWorker = this.workers.get(hostId);
    if (activeWorker) {
      activeWorker.close();
      this.workers.delete(hostId);
    }
    let state: RuntimeState;
    try {
      state = await this.inspectRuntime(host);
      this.pendingHostKeys.delete(host.id);
    } catch (error) {
      if (isHostKeyVerificationRequired(error)) {
        this.recordPendingHostKey(host.id, error.verification);
        this.runtimeStates.set(host.id, { status: "unknown" });
        this.statusErrors.delete(host.id);
        return this.toSummary(host);
      }
      throw error;
    }
    this.runtimeStates.set(host.id, { ...state, status: "installing" });
    const bundlePath = resolveRuntimeBundlePath();
    if (!bundlePath) {
      const message = `找不到可上传的 OmniBuddy Linux 远程运行包。请下载 omnibuddy-remote-runtime-linux-${process.arch}-${REMOTE_RUNTIME_REQUIRED_VERSION}.tar.gz，放入项目的 apps/remote-worker/release 目录后重试。`;
      const failed = { status: "error" as const, error: message, version: state.version };
      this.runtimeStates.set(host.id, failed);
      this.statusErrors.set(host.id, message);
      throw new Error(message);
    }
    try {
      const bundleInfo = await stat(bundlePath);
      if (!bundleInfo.isFile()) throw new Error("远程运行包路径不是文件。");
      const hostKey = join(this.keysRoot, host.id, "id_ed25519");
      const knownHosts = join(this.keysRoot, host.id, "known_hosts");
      const privateKey = host.authMethod === "key" ? await readFile(hostKey) : undefined;
      const password = host.authMethod === "password" ? this.decryptPassword(host) : undefined;
      const installedVersion = await uploadAndInstallRuntime({
        target: workerSshHost(host.sshTarget),
        port: host.port,
        username: host.username,
        ...(privateKey ? { privateKey } : {}),
        ...(password ? { password } : {}),
        authMethod: host.authMethod,
        knownHostsFile: knownHosts,
        hostKeyAlias: `omnibuddy-${host.id}`,
      }, bundlePath, reportProgress);
      const runtime: RuntimeState = {
        status: isRuntimeOutdated(installedVersion) ? "update-available" : "ready",
        version: installedVersion,
      };
      this.runtimeStates.set(host.id, runtime);
      this.statusErrors.delete(host.id);
      return this.toSummary(host);
    } catch (error) {
      if (isHostKeyVerificationRequired(error)) {
        this.recordPendingHostKey(host.id, error.verification);
        this.runtimeStates.set(host.id, { status: "unknown", version: state.version });
        this.statusErrors.delete(host.id);
        return this.toSummary(host);
      }
      const message = errorMessage(error);
      this.runtimeStates.set(host.id, { status: "error", error: message, version: state.version });
      this.statusErrors.set(host.id, message);
      throw new Error(message);
    }
  }

  async disconnect(hostId: string): Promise<void> {
    this.requireHost(hostId);
    this.connectionAbortControllers.get(hostId)?.abort();
    const connecting = this.connecting.get(hostId);
    await this.serializeHostOperation(hostId, async () => {
      if (connecting) {
        try { await connecting; } catch { /* A cancelled connection is expected here. */ }
      }
      const worker = this.workers.get(hostId);
      this.statusErrors.delete(hostId);
      worker?.close();
    });
  }

  listWorkspaces(hostId: string): Promise<RemoteWorkspaceSummary[]> {
    return this.request(hostId, "list-workspaces", {});
  }

  workspaceFiles(hostId: string, cwd: string) {
    return {
      listDirectory: (path: string) => this.request<WorkspaceFileEntry[] | null>(hostId, "file-list", { cwd, path }),
      readPreview: (path: string) => this.request<WorkspaceFilePreview | null>(hostId, "file-preview", { cwd, path }),
      readDocumentRange: (path: string, range: WorkspaceFileRange) => this.request<string>(hostId, "file-document-range", { cwd, path, range }),
      readMediaRange: (path: string, range: WorkspaceFileRange) => this.request<string>(hostId, "file-media-range", { cwd, path, range }),
      gitStatus: () => this.request<WorkspaceGitEntry[] | null>(hostId, "file-git", { cwd }),
      gitReview: (request: GitReviewRequest) => this.request<GitReview | null>(hostId, "file-git-review", { cwd, request }),
      searchFiles: async (query: string, options?: WorkspaceSearchOptions, signal?: AbortSignal) => {
        const worker = this.requireWorker(hostId);
        const searchId = randomUUID();
        const cancel = () => { void worker.request("file-cancel-search", { searchId }).catch(() => {}); };
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          return await this.request<WorkspaceFileSearch>(hostId, "file-search", { cwd, query, searchId, options });
        } finally {
          signal?.removeEventListener("abort", cancel);
        }
      },
      watchDirectory: (path: string, onChange: (change: WorkspaceFileChange) => void) => {
        // Keep the root subscription alive across worker replacements. The UI
        // recreates the nested watches when its directory tree mounts again.
        let stop: (() => void) | undefined;
        const connect = (id: string, online: boolean) => {
          if (id !== hostId) return;
          stop?.();
          stop = this.workers.get(id)?.watchDirectory(cwd, path, onChange);
          if (!path) onChange({ kind: "connection", online });
        };
        if (!path) this.connectionListeners.add(connect);
        connect(hostId, this.workers.has(hostId));
        return () => {
          this.connectionListeners.delete(connect);
          stop?.();
        };
      },
    };
  }

  createWorkspace(hostId: string, name: string): Promise<RemoteWorkspaceSummary> {
    return this.request(hostId, "create-workspace", { name });
  }

  modelSettings(hostId: string): ModelSettingsControls {
    const request = <T>(command: string, values: Record<string, unknown>) =>
      this.request<T>(hostId, `model-${command}`, values);
    return {
      listProviders: () => request<ModelProviderSettings[]>("list-providers", {}),
      listApis: () => request<ModelApiOption[]>("list-apis", {}),
      listUpstreamModels: (input: ModelUpstreamModelsInput) => request("list-upstream-models", { input }),
      setBuiltinModelLimits: (providerId: string, modelId: string, limits: BuiltinModelLimitsPatch) =>
        request("set-builtin-model-limits", { providerId, modelId, limits }),
      setModelEnabled: (providerId: string, modelId: string, enabled: boolean) =>
        request("set-builtin-model-enabled", { providerId, modelId, enabled }),
      testNetwork: (providerId) => request("test-network", { providerId }),
      testModel: (providerId, modelId) => request("test-model", { providerId, modelId }),
      removeCredential: (providerId) => request("remove-credential", { providerId }),
      saveProviderSettings: (providerId, baseUrl, apiKey) =>
        request("save-provider-settings", { providerId, baseUrl, apiKey }),
      addCustomProvider: (input: ModelProviderInput) => request("add-custom-provider", { input }),
      updateCustomProvider: (input: ModelProviderInput) => request("update-custom-provider", { input }),
      removeCustomProvider: (providerId) => request("remove-custom-provider", { providerId }),
    };
  }

  resourceSettings(hostId: string): RemoteResourceSettingsControls {
    const request = <T>(command: string, values: Record<string, unknown> = {}) =>
      this.request<T>(hostId, `resource-${command}`, values);
    return {
      readToolSettings: () => request<AgentToolSettings>("read-tools"),
      setAgentPreamble: async (preamble) => { await request("set-agent-preamble", { preamble }); },
      setNarrationMode: async (mode) => { await request("set-narration-mode", { mode }); },
      setCodemodeEnabled: async (enabled) => { await request("set-codemode-enabled", { enabled }); },
      setPluginEnabled: async (pluginId, enabled) => { await request("set-plugin-enabled", { pluginId, enabled }); },
      listSkills: (cwd) => request<AgentSkillsList>("list-skills", cwd ? { cwd } : {}),
      setSkillEnabled: async (skillId, enabled, cwd) => {
        await request("set-skill-enabled", { skillId, enabled, ...(cwd ? { cwd } : {}) });
      },
      readMcpConfig: () => request<AgentMcpConfigView>("read-mcp-config"),
      saveMcpConfig: async (text) => { await request("save-mcp-config", { text }); },
      reloadResources: async () => { await request("reload"); },
    };
  }

  async listSessions(hostId: string, cwd: string): Promise<unknown[]> {
    return this.request<unknown[]>(hostId, "list-sessions", { cwd });
  }

  async getSessionHistory(hostId: string, cwd: string, sessionId: string): Promise<ConversationHistoryItem[]> {
    // Older workers ignore format and return only the visible text of each message.
    type LegacyLine = { id: string; role: "user" | "assistant"; text: string };
    const items = await this.request<(ConversationHistoryItem | LegacyLine)[]>(hostId, "session-history", { cwd, sessionId, format: "runs" });
    const history: ConversationHistoryItem[] = [];
    for (const item of items) {
      if (!("role" in item)) history.push(item);
      else if (item.role === "user") history.push({ id: item.id, prompt: item.text, startedAt: 0, status: "completed", steps: [] });
      else {
        const last = history.at(-1);
        const step = { streaming: false, parts: [{ type: "text" as const, text: item.text }] };
        if (last && "steps" in last) last.steps.push(step);
        else history.push({ id: item.id, prompt: "", startedAt: 0, status: "completed", steps: [step] });
      }
    }
    return history;
  }

  readChanges(hostId: string, cwd: string, sessionId: string, runId: string, toolId?: string) {
    return this.request<FileChangeDiff[]>(hostId, "read-changes", { cwd, sessionId, runId, toolId });
  }

  previewChanges(hostId: string, cwd: string, sessionId: string, runId: string, action: ChangeAction) {
    return this.request<ChangePreviewFile[]>(hostId, "preview-changes", { cwd, sessionId, runId, action });
  }

  applyChanges(hostId: string, cwd: string, sessionId: string, runId: string, action: ChangeAction) {
    return this.request<RunChanges["state"]>(hostId, "apply-changes", { cwd, sessionId, runId, action });
  }

  async attachment(hostId: string, method: keyof AttachmentControls, input: unknown) {
    return this.request(hostId, "attachment", { method, input });
  }

  async createSession(hostId: string, cwd: string, reservation?: AttachmentDraft): Promise<unknown> {
    return this.request(hostId, "create-session", { cwd, reservation });
  }

  forkSession(hostId: string, cwd: string, sessionId: string, point: ConversationForkPoint) {
    return this.request<ConversationSummary>(hostId, "fork-session", { cwd, sessionId, point });
  }

  async updateSession(hostId: string, cwd: string, sessionId: string, changes: ConversationUpdate): Promise<void> {
    await this.request(hostId, "update-session", { cwd, sessionId, changes });
  }

  async removeSession(hostId: string, cwd: string, sessionId: string): Promise<void> {
    await this.request(hostId, "delete-session", { cwd, sessionId });
  }

  async startTurn(
    hostId: string,
    request: AgentRunRequest,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle> {
    const client = this.requireWorker(hostId);
    return client.startTurn(request, hostId, onEvent);
  }

  async listModels(hostId: string, cwd: string): Promise<AgentModelOption[]> {
    return this.request(hostId, "model-list", { cwd });
  }

  async getModelSettings(hostId: string, cwd: string, sessionId: string): Promise<AgentModelSettings | undefined> {
    return this.request(hostId, "model-get-session", { cwd, sessionId });
  }

  async setModelSettings(hostId: string, cwd: string, sessionId: string, settings: AgentModelSelection): Promise<void> {
    await this.request(hostId, "model-set-session", { cwd, sessionId, settings });
  }

  async getContextUsage(hostId: string, cwd: string, sessionId: string): Promise<ContextUsageInfo | null> {
    return this.request(hostId, "context-usage", { cwd, sessionId });
  }

  async compact(hostId: string, cwd: string, sessionId: string, instructions?: string, onStart?: () => void): Promise<ManualCompactionResult> {
    return this.request(hostId, "compact", { cwd, sessionId, instructions }, onStart);
  }

  async abort(runId: string): Promise<void> {
    const client = [...this.workers.values()].find((candidate) => candidate.hasRun(runId));
    if (!client) throw new Error("找不到正在运行的远程任务，可能连接已断开。");
    await client.abort(runId);
  }

  dispose(): void {
    for (const controller of this.connectionAbortControllers.values()) controller.abort();
    this.connectionAbortControllers.clear();
    for (const worker of this.workers.values()) worker.close();
    this.workers.clear();
  }

  private async serializeHostOperation<T>(hostId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.hostOperations.get(hostId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolvePromise) => { release = resolvePromise; });
    this.hostOperations.set(hostId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.hostOperations.get(hostId) === current) this.hostOperations.delete(hostId);
    }
  }

  private recordPendingHostKey(hostId: string, verification: PendingHostKey): void {
    this.pendingHostKeys.set(hostId, verification);
    this.statusErrors.delete(hostId);
  }

  private async connectDirect(host: StoredHost, signal: AbortSignal): Promise<RemoteHostSummary> {
    this.statusErrors.delete(host.id);
    const hostKey = join(this.keysRoot, host.id, "id_ed25519");
    const knownHosts = join(this.keysRoot, host.id, "known_hosts");
    try {
      await mkdir(join(this.keysRoot, host.id), { recursive: true });
      if (host.authMethod === "key") {
        host.clientPublicKey = await this.ensureClientKey(hostKey, host.id);
      }
      const privateKey = host.authMethod === "key" ? await readFile(hostKey) : undefined;
      const password = host.authMethod === "password"
        ? this.decryptPassword(host)
        : undefined;
      this.assertConnectionActive(host.id, signal);
      const runtime = await this.inspectRuntime(host, { privateKey, password, hostKeyFile: knownHosts });
      this.pendingHostKeys.delete(host.id);
      this.runtimeStates.set(host.id, runtime);
      if (runtime.status === "missing") {
        // Missing runtime is a supported pre-install state, not an SSH error.
        // Keep the host disconnected so the UI can offer installation.
        this.statusErrors.delete(host.id);
        return this.toSummary(host);
      }
      if (runtime.status === "error") {
        const message = runtime.error ?? "无法确认远端 OmniBuddy 运行服务状态。";
        this.statusErrors.set(host.id, message);
        return this.toSummary(host);
      }
      const worker = new RemoteWorkerClient({
        target: workerSshHost(host.sshTarget),
        port: host.port,
        username: host.username,
        ...(privateKey ? { privateKey } : {}),
        ...(password ? { password } : {}),
        authMethod: host.authMethod,
        knownHostsFile: knownHosts,
        hostKeyAlias: `omnibuddy-${host.id}`,
      }, () => {
        if (this.workers.get(host.id) !== worker) return;
        this.workers.delete(host.id);
        for (const listener of this.connectionListeners) listener(host.id, false);
      });
      try {
        await worker.waitUntilReady();
        this.assertConnectionActive(host.id, signal);
      } catch (error) {
        worker.close();
        throw error;
      }
      this.workers.get(host.id)?.close();
      this.workers.set(host.id, worker);
      for (const listener of this.connectionListeners) listener(host.id, true);
      return this.toSummary(host);
    } catch (error) {
      if (isHostKeyVerificationRequired(error)) throw error;
      const message = errorMessage(error);
      if (!signal.aborted && this.hosts.has(host.id)) this.statusErrors.set(host.id, message);
      throw new Error(message);
    }
  }

  private async ensureClientKey(identityFile: string, hostId: string): Promise<string> {
    await mkdir(dirname(identityFile), { recursive: true });
    try {
      await readFile(identityFile);
      await readFile(`${identityFile}.pub`);
    } catch {
      await rm(identityFile, { force: true });
      await rm(`${identityFile}.pub`, { force: true });
      await execFileAsync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", `omnibuddy:${hostId}`, "-f", identityFile], { windowsHide: true });
    }
    const publicKey = (await readFile(`${identityFile}.pub`, "utf8")).trim();
    if (!publicKey.startsWith("ssh-ed25519 ")) throw new Error("本机 SSH 公钥格式不正确。");
    return publicKey;
  }

  private decryptPassword(host: StoredHost): string {
    if (!host.passwordEncrypted) throw new Error("此 SSH 主机没有保存密码，请删除后重新添加并输入密码。");
    if (!hasSecurePasswordStorage()) throw new Error("系统安全存储不可用或加密等级不足，无法读取 SSH 密码。");
    try {
      return safeStorage.decryptString(Buffer.from(host.passwordEncrypted, "base64"));
    } catch {
      throw new Error("无法解密已保存的 SSH 密码。请删除此主机后重新添加。");
    }
  }

  private assertConnectionActive(hostId: string, signal: AbortSignal): void {
    if (signal.aborted || !this.hosts.has(hostId)) throw new Error("SSH 连接已取消。");
  }

  private async request<T>(hostId: string, command: string, values: Record<string, unknown>, onStart?: () => void): Promise<T> {
    const worker = this.requireWorker(hostId);
    const response = await worker.request(command, values, onStart);
    if (!response.ok) throw new Error(response.error || "远程 Pi 服务请求失败。");
    return response.result as T;
  }

  private requireHost(hostId: string): StoredHost {
    const host = this.hosts.get(hostId);
    if (!host) throw new Error("SSH 主机不存在或已删除。");
    return host;
  }

  private requireWorker(hostId: string): RemoteWorkerClient {
    const worker = this.workers.get(hostId);
    if (!worker?.isAlive) throw new Error("远程主机尚未连接，请先连接 SSH 主机。");
    return worker;
  }

  private toSummary(host: StoredHost): RemoteHostSummary {
    const worker = this.workers.get(host.id);
    const runtime = this.runtimeStates.get(host.id) ?? { status: "unknown" as const };
    return {
      id: host.id,
      label: host.label,
      sshTarget: host.sshTarget,
      port: host.port,
      authMethod: host.authMethod,
      username: host.username,
      ...(host.clientPublicKey ? { clientPublicKey: host.clientPublicKey } : {}),
      status: this.pendingHostKeys.has(host.id)
        ? "unverified"
        : worker?.isAlive
          ? "connected"
          : this.connecting.has(host.id)
            ? "connecting"
            : this.statusErrors.has(host.id)
              ? "error"
              : "disconnected",
      ...(this.statusErrors.has(host.id) ? { error: this.statusErrors.get(host.id) } : {}),
      ...(this.pendingHostKeys.has(host.id) ? {
        hostKeyVerification: {
          fingerprint: this.pendingHostKeys.get(host.id)!.fingerprint,
          changed: this.pendingHostKeys.get(host.id)!.changed,
        },
      } : {}),
      runtimeStatus: runtime.status,
      ...(runtime.version ? { runtimeVersion: runtime.version } : {}),
      runtimeRequiredVersion: REMOTE_RUNTIME_REQUIRED_VERSION,
    };
  }

  private async inspectRuntime(
    host: StoredHost,
    credentials?: { privateKey?: Buffer; password?: string; hostKeyFile?: string },
  ): Promise<RuntimeState> {
    const hostKey = join(this.keysRoot, host.id, "id_ed25519");
    const knownHosts = credentials?.hostKeyFile ?? join(this.keysRoot, host.id, "known_hosts");
    await mkdir(join(this.keysRoot, host.id), { recursive: true });
    const privateKey = credentials?.privateKey ?? (host.authMethod === "key" ? await readFile(hostKey) : undefined);
    const password = credentials?.password ?? (host.authMethod === "password" ? this.decryptPassword(host) : undefined);
    const result = await runRemoteCommand({
      target: workerSshHost(host.sshTarget),
      port: host.port,
      username: host.username,
      ...(privateKey ? { privateKey } : {}),
      ...(password ? { password } : {}),
      authMethod: host.authMethod,
      knownHostsFile: knownHosts,
      hostKeyAlias: `omnibuddy-${host.id}`,
    }, REMOTE_RUNTIME_PROBE_COMMAND);
    const line = result.stdout.trim().split(/\r?\n/u)[0] ?? "";
    if (line === "missing") return { status: "missing" };
    let version = "";
    try {
      const payload = JSON.parse(line) as { version?: unknown };
      if (typeof payload.version === "string") version = payload.version.trim();
    } catch {
      return { status: "error", error: result.stderr.trim() || "远端运行服务探测返回了无效结果。" };
    }
    if (!version || version === "unknown") return { status: "ready" };
    return { status: isRuntimeOutdated(version) ? "update-available" : "ready", version };
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.hostsFilePath), { recursive: true });
    const temporaryPath = `${this.hostsFilePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify([...this.hosts.values()], null, 2)}\n`, { mode: 0o600 });
    await rename(temporaryPath, this.hostsFilePath);
  }
}

interface RemoteWorkerOptions {
  target: string;
  port: number;
  username: string;
  privateKey?: Buffer;
  password?: string;
  authMethod: "key" | "password";
  knownHostsFile: string;
  hostKeyAlias: string;
}

interface RemoteCommandOptions extends RemoteWorkerOptions {}

interface RemoteCommandResult {
  stdout: string;
  stderr: string;
}

function runRemoteCommand(options: RemoteCommandOptions, command: string): Promise<RemoteCommandResult> {
  const client = new (loadSsh2().Client)();
  return new Promise<RemoteCommandResult>((resolvePromise, rejectPromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      client.end();
      if (error) rejectPromise(error);
      else resolvePromise({ stdout, stderr });
    };
    client.on("error", (error) => finish(new Error(errorMessage(error))));
    client.on("ready", () => {
      client.exec(command, { pty: false }, (error, channel) => {
        if (error) {
          finish(error);
          return;
        }
        channel.setEncoding("utf8");
        channel.stderr.setEncoding("utf8");
        channel.on("data", (chunk: string) => { stdout += chunk; });
        channel.stderr.on("data", (chunk: string) => { stderr += chunk; });
        channel.on("error", (channelError: Error) => finish(channelError));
        channel.on("close", () => finish());
      });
    });
    timer = setTimeout(() => finish(new Error("等待远端 OmniBuddy 运行服务探测超时。")), 20_000);
    client.connect({
      host: options.target,
      port: options.port,
      username: options.username,
      ...(options.privateKey ? { privateKey: options.privateKey } : {}),
      ...(options.password ? { password: options.password } : {}),
      authHandler: [options.authMethod === "password" ? "password" : "publickey"],
      readyTimeout: 20_000,
      hostVerifier: (key: Buffer, callback: (verified: boolean) => void) => {
        void verifyHostKeyFile(options.knownHostsFile, options.hostKeyAlias, key)
          .then(callback)
          .catch((error: unknown) => {
            finish(error instanceof Error ? error : new Error(String(error)));
            callback(false);
          });
      },
    });
  });
}

/** Upload a prepared Linux runtime archive and publish it atomically in the user's home. */
function uploadAndInstallRuntime(options: RemoteCommandOptions, bundlePath: string, reportProgress: (progress: RemoteRuntimeInstallProgress) => void): Promise<string> {
  const transferId = randomUUID();
  const remoteArchive = `/tmp/omnibuddy-runtime-${transferId}.tar.gz`;
  const installCommand = [
    "set -eu",
    `archive='${remoteArchive}'`,
    "base=\"$HOME/.omnibuddy\"",
    "releases=\"$base/releases\"",
    `stage=\"$releases/.staging-${transferId}\"`,
    "mkdir -p \"$releases\"",
    "command -v tar >/dev/null 2>&1 || { echo '远端缺少 tar，无法解压 OmniBuddy 运行包。' >&2; exit 42; }",
    "rm -rf \"$stage\"",
    "mkdir -p \"$stage\"",
    "printf '__OMNIBUDDY_INSTALL_PROGRESS__:extracting\\n'",
    "tar -xzf \"$archive\" -C \"$stage\"",
    "printf '__OMNIBUDDY_INSTALL_PROGRESS__:verifying\\n'",
    "test -x \"$stage/bin/omnibuddy-worker\"",
    "metadata=$(\"$stage/bin/omnibuddy-worker\" --version)",
    "version=$(printf '%s\\n' \"$metadata\" | sed -n 's/.*\"version\":\"\\([^\"]*\\)\".*/\\1/p')",
    "test -n \"$version\"",
    "case \"$version\" in ''|*[!0-9A-Za-z._+-]*) echo '远端运行包版本号无效。' >&2; exit 43 ;; esac",
    "release=\"$releases/$version\"",
    `backup=\"$releases/.backup-$version-${transferId}\"`,
    "current=\"$base/current\"",
    `current_tmp=\"$base/.current-${transferId}\"`,
    `current_backup=\"$base/.current-backup-${transferId}\"`,
    "old_release_moved=0",
    "old_current_moved=0",
    "restore_release() { rm -rf \"$release\"; if [ \"$old_release_moved\" = 1 ] && [ -e \"$backup\" ]; then mv \"$backup\" \"$release\"; fi; }",
    "restore_current() { if [ \"$old_current_moved\" = 1 ]; then rm -rf \"$current\"; if [ -e \"$current_backup\" ] || [ -L \"$current_backup\" ]; then mv \"$current_backup\" \"$current\"; fi; fi; }",
    "trap 'status=$?; rm -f \"$archive\" \"$current_tmp\"; rm -rf \"$stage\"; if [ \"$status\" -ne 0 ]; then restore_release; restore_current; fi; exit \"$status\"' EXIT",
    "printf '__OMNIBUDDY_INSTALL_PROGRESS__:publishing\\n'",
    "if [ -e \"$release\" ] || [ -L \"$release\" ]; then rm -rf \"$backup\"; mv \"$release\" \"$backup\"; old_release_moved=1; fi",
    "mv \"$stage\" \"$release\"",
    "ln -s \"$release\" \"$current_tmp\"",
    "if [ -e \"$current\" ] || [ -L \"$current\" ]; then rm -rf \"$current_backup\"; mv \"$current\" \"$current_backup\"; old_current_moved=1; fi",
    "mv -Tf \"$current_tmp\" \"$current\"",
    "rm -rf \"$backup\"",
    "rm -rf \"$current_backup\"",
    "old_release_moved=0",
    "old_current_moved=0",
    "printf '%s\\n' \"$version\"",
  ].join("; ");
  const client = new (loadSsh2().Client)();
  return new Promise<string>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, version?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      client.end();
      if (error) rejectPromise(error);
      else if (version) resolvePromise(version);
      else rejectPromise(new Error("远端安装没有返回运行时版本。"));
    };
    client.on("error", (error) => finish(new Error(errorMessage(error))));
    reportProgress({ stage: "connecting", detail: "正在连接远端服务器" });
    client.on("ready", () => {
      client.sftp((sftpError, sftp) => {
        if (sftpError || !sftp) {
          finish(sftpError ?? new Error("远端 SSH 不支持 SFTP，无法上传运行包。"));
          return;
        }
        let lastReportedPercentage = -1;
        let lastReportedAt = 0;
        reportProgress({ stage: "uploading", detail: "正在上传运行包" });
        sftp.fastPut(bundlePath, remoteArchive, {
          step: (transferredBytes, _chunkBytes, totalBytes) => {
            const percentage = totalBytes > 0 ? Math.min(100, Math.floor((transferredBytes / totalBytes) * 100)) : 0;
            const now = Date.now();
            if (percentage !== lastReportedPercentage && (percentage === 100 || now - lastReportedAt >= 200)) {
              lastReportedPercentage = percentage;
              lastReportedAt = now;
              reportProgress({ stage: "uploading", detail: "正在上传运行包", transferredBytes, totalBytes, percentage });
            }
          },
        }, (uploadError) => {
          if (uploadError) {
            finish(uploadError);
            return;
          }
          client.exec(installCommand, { pty: false }, (execError, channel) => {
            if (execError) {
              finish(execError);
              return;
            }
            let stdoutPending = "";
            let stderr = "";
            const outputLines: string[] = [];
            const progressPrefix = "__OMNIBUDDY_INSTALL_PROGRESS__:";
            const processOutputLine = (line: string) => {
              if (line.startsWith(progressPrefix)) {
                const phase = line.slice(progressPrefix.length).trim();
                const detail = phase === "extracting"
                  ? "正在解压运行包"
                  : phase === "verifying"
                    ? "正在验证运行服务"
                    : phase === "publishing"
                      ? "正在完成安装"
                      : undefined;
                if (detail) reportProgress({ stage: "installing", detail });
              } else if (line.trim()) {
                outputLines.push(line);
              }
            };
            channel.setEncoding("utf8");
            channel.stderr.setEncoding("utf8");
            channel.on("data", (chunk: string) => {
              const lines = (stdoutPending + chunk).split(/\r?\n/u);
              stdoutPending = lines.pop() ?? "";
              lines.forEach(processOutputLine);
            });
            channel.stderr.on("data", (chunk: string) => { stderr += chunk; });
            channel.on("error", (channelError: Error) => finish(channelError));
            channel.on("close", (code: number | null) => {
              if (stdoutPending) processOutputLine(stdoutPending);
              if (code !== 0) {
                finish(new Error(stderr.trim() || `远端安装失败（退出码 ${String(code)}）。`));
                return;
              }
              const version = outputLines.at(-1)?.trim();
              finish(undefined, version);
            });
          });
        });
      });
    });
    timer = setTimeout(() => finish(new Error("远端运行包安装等待超过 10 分钟，已超时。")), REMOTE_RUNTIME_INSTALL_TIMEOUT_MS);
    client.connect({
      host: options.target,
      port: options.port,
      username: options.username,
      ...(options.privateKey ? { privateKey: options.privateKey } : {}),
      ...(options.password ? { password: options.password } : {}),
      authHandler: [options.authMethod === "password" ? "password" : "publickey"],
      readyTimeout: 20_000,
      hostVerifier: (key: Buffer, callback: (verified: boolean) => void) => {
        void verifyHostKeyFile(options.knownHostsFile, options.hostKeyAlias, key)
          .then(callback)
          .catch((error: unknown) => {
            finish(error instanceof Error ? error : new Error(String(error)));
            callback(false);
          });
      },
    });
  });
}


class RemoteWorkerClient {
  private readonly client: Client;
  private channel?: ClientChannel;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly fileWatches = new Map<string, (change: WorkspaceFileChange) => void>();
  private readonly prompts = new Map<string, PendingPrompt>();
  private readonly abandonedPrompts = new Set<string>();
  private readonly runs = new Map<string, string>();
  private readonly ready: Promise<void>;
  private promptAttachments = false;
  private editLastTurn = false;
  private resolveReady!: () => void;
  private rejectReady!: (error: Error) => void;
  private outputBuffer = "";
  private diagnostics = "";
  private alive = true;
  private hostKeyError?: Error;

  constructor(options: RemoteWorkerOptions, private readonly onClose: () => void) {
    this.client = new (loadSsh2().Client)();
    this.ready = new Promise<void>((resolveReady, rejectReady) => {
      this.resolveReady = resolveReady;
      this.rejectReady = rejectReady;
    });
    this.client.on("error", (error) => this.fail(this.hostKeyError ?? sshLoginError(error, options.authMethod)));
    this.client.on("close", () => this.fail(new Error(`远程 SSH 服务已断开${this.diagnostics.trim() ? `：${this.diagnostics.trim()}` : ""}`)));
    this.client.on("ready", () => {
      this.client.exec(REMOTE_WORKER_COMMAND, { pty: false }, (error, channel) => {
        if (error) {
          this.fail(error);
          return;
        }
        this.channel = channel;
        channel.setEncoding("utf8");
        channel.stderr.setEncoding("utf8");
        channel.on("data", (chunk: string) => this.consume(chunk));
        channel.stderr.on("data", (chunk: string) => {
          this.diagnostics = `${this.diagnostics}${chunk}`.slice(-8000);
        });
        channel.on("error", (channelError: Error) => this.fail(channelError));
        channel.on("close", () => this.fail(new Error(`远程 SSH 服务已断开${this.diagnostics.trim() ? `：${this.diagnostics.trim()}` : ""}`)));
      });
    });
    this.client.connect({
      host: options.target,
      port: options.port,
      username: options.username,
      ...(options.privateKey ? { privateKey: options.privateKey } : {}),
      ...(options.password ? { password: options.password } : {}),
      authHandler: [options.authMethod === "password" ? "password" : "publickey"],
      readyTimeout: 20_000,
      hostVerifier: (key: Buffer, callback: (verified: boolean) => void) => {
        void verifyHostKeyFile(options.knownHostsFile, options.hostKeyAlias, key).then(callback).catch((error: unknown) => {
          this.hostKeyError = error instanceof Error ? error : new Error(String(error));
          callback(false);
        });
      },
    });
  }

  get isAlive(): boolean { return this.alive; }

  async waitUntilReady(): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.ready,
        new Promise<void>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`等待远端 Pi 服务超时。${this.diagnostics.trim() ? ` ${this.diagnostics.trim()}` : ""}`)), 30000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async request(command: string, values: Record<string, unknown>, onStart?: () => void): Promise<WorkerMessage> {
    const id = randomUUID();
    const responsePromise = new Promise<WorkerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("等待远端 Pi 服务响应超时，请检查远程主机连接后重试。"));
      }, command === "compact" ? 300_000 : WORKER_REQUEST_TIMEOUT_MS);
      this.pending.set(id, { timer, resolve, reject, onStart });
    });
    try {
      this.write({ id, command, ...values });
    } catch (error) {
      const pending = this.pending.get(id);
      if (pending) clearTimeout(pending.timer);
      this.pending.delete(id);
      throw error;
    }
    return responsePromise.finally(() => {
      const pending = this.pending.get(id);
      if (pending) clearTimeout(pending.timer);
      this.pending.delete(id);
    });
  }

  async startTurn(
    request: AgentRunRequest,
    hostId: string,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle> {
    if (request.edit && !this.editLastTurn) {
      throw new Error("当前 SSH 运行服务不支持编辑重发，请升级后重试。");
    }
    if (request.attachments?.length && !this.promptAttachments) {
      throw new Error("当前 SSH 运行服务不支持附件，请升级远端运行服务后重试。");
    }
    const id = randomUUID();
    let accept!: (message: WorkerMessage) => void;
    let reject!: (error: Error) => void;
    let complete!: (status: AgentRunTerminalStatus) => void;
    let acceptanceTimer!: ReturnType<typeof setTimeout>;
    const accepted = new Promise<WorkerMessage>((resolve, rejectPromise) => { accept = resolve; reject = rejectPromise; });
    const completion = new Promise<AgentRunTerminalStatus>((resolve) => { complete = resolve; });
    acceptanceTimer = setTimeout(() => {
      const prompt = this.prompts.get(id);
      if (!prompt || prompt.accepted) return;
      this.prompts.delete(id);
      this.promptEventHandlers.delete(id);
      this.abandonedPrompts.add(id);
      prompt.reject(new Error("远端 Pi 接受任务超时，请确认 API 密钥和远程主机状态。"));
    }, PROMPT_ACCEPTANCE_TIMEOUT_MS);
    this.prompts.set(id, { accepted: false, acceptanceTimer, accept, reject, complete });
    this.promptEventHandlers.set(id, (message) => {
      if (message.type === "event" && message.payload !== undefined) {
        onEvent({ sessionId: message.sessionId ?? request.sessionId, runId: message.runId ?? id, hostId, sequence: message.sequence, payload: message.payload });
      }
    });
    try {
      this.write({
        id, command: "prompt", cwd: request.cwd, sessionId: request.sessionId,
        prompt: request.prompt, attachments: request.attachments, model: request.model, edit: request.edit,
      });
    } catch (error) {
      clearTimeout(acceptanceTimer);
      this.prompts.delete(id);
      this.promptEventHandlers.delete(id);
      throw error;
    }
    const response = await accepted;
    if (!response.ok) {
      this.prompts.delete(id);
      this.promptEventHandlers.delete(id);
      throw new Error(response.error || "远程 Pi 无法开始本轮对话。");
    }
    const result = response.result as { runId?: string } | undefined;
    if (!result?.runId) {
      this.prompts.delete(id);
      this.promptEventHandlers.delete(id);
      throw new Error("远程 Pi 未返回任务编号。");
    }
    const { runId } = result;
    return {
      runId, completion,
      updateQueue: async (action) => {
        const response = await this.request("update-queue", { runId, action });
        if (!response.ok) throw new Error(response.error || "远程消息队列更新失败。");
      },
    };
  }

  private readonly promptEventHandlers = new Map<string, (message: WorkerMessage) => void>();

  hasRun(runId: string): boolean { return this.runs.has(runId); }

  async abort(runId: string): Promise<void> {
    const response = await this.request("abort", { runId });
    if (!response.ok) throw new Error(response.error || "无法停止远程任务。");
  }

  close(): void {
    if (!this.alive) return;
    this.fail(new Error("远程 SSH 服务已断开。"));
    this.channel?.close();
    this.client.end();
  }

  watchDirectory(cwd: string, path: string, onChange: (change: WorkspaceFileChange) => void) {
    const watchId = randomUUID();
    this.fileWatches.set(watchId, onChange);
    void this.request("file-watch", { cwd, path, watchId }).then((reply) => {
      if (!reply.ok) throw new Error(reply.error);
    }).catch(() => this.fileWatches.get(watchId)?.({ kind: "unavailable" }));
    return () => {
      if (!this.fileWatches.delete(watchId)) return;
      void this.request("file-unwatch", { watchId }).catch(() => {});
    };
  }

  private consume(chunk: string): void {
    this.outputBuffer += chunk;
    let newline = this.outputBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.outputBuffer.slice(0, newline).trim();
      this.outputBuffer = this.outputBuffer.slice(newline + 1);
      newline = this.outputBuffer.indexOf("\n");
      if (!line) continue;
      let message: WorkerMessage;
      try {
        message = JSON.parse(line) as WorkerMessage;
      } catch {
        this.diagnostics = `${this.diagnostics}${line}\n`.slice(-8000);
        continue;
      }
      if (message.type === "ready") {
        this.promptAttachments = message.promptAttachments === true;
        this.editLastTurn = message.editLastTurn === true;
        this.resolveReady();
        continue;
      }
      if (message.type === "file-change" && message.id) {
        this.fileWatches.get(message.id)?.(message.payload as WorkspaceFileChange);
        continue;
      }
      if (message.type === "manual_compaction_start" && message.id) {
        this.pending.get(message.id)?.onStart?.();
        continue;
      }
      if (message.type === "event" && message.id) {
        this.promptEventHandlers.get(message.id)?.(message);
        continue;
      }
      if (message.type !== "response" || !message.id) continue;
      if (this.abandonedPrompts.delete(message.id)) {
        const result = message.result as { runId?: string } | undefined;
        if (message.ok && result?.runId && !message.runId) {
          void this.abort(result.runId).catch((error: unknown) => {
            this.diagnostics = `${this.diagnostics}${errorMessage(error)}\n`.slice(-8000);
          });
        }
        continue;
      }
      const prompt = this.prompts.get(message.id);
      if (prompt) {
        if (!prompt.accepted) {
          prompt.accepted = true;
          clearTimeout(prompt.acceptanceTimer);
          const result = message.result as { runId?: string } | undefined;
          if (message.ok && result?.runId) this.runs.set(result.runId, message.id);
          prompt.accept(message);
          if (!message.ok) {
            this.prompts.delete(message.id);
            this.promptEventHandlers.delete(message.id);
          }
        } else {
          const result = message.result as { status?: AgentRunTerminalStatus } | undefined;
          const status = result?.status ?? "failed";
          prompt.complete(status);
          this.runs.delete(message.runId ?? "");
          this.prompts.delete(message.id);
          this.promptEventHandlers.delete(message.id);
        }
        continue;
      }
      const pending = this.pending.get(message.id);
      if (pending) {
        clearTimeout(pending.timer);
        pending.resolve(message);
      }
      this.pending.delete(message.id);
    }
  }

  private write(value: Record<string, unknown>): void {
    if (!this.alive || !this.channel?.writable) throw new Error("远程 SSH 服务未连接。");
    this.channel.write(`${JSON.stringify(value)}\n`);
  }


  private fail(error: Error): void {
    if (!this.alive) return;
    this.alive = false;
    this.fileWatches.clear();
    this.onClose();
    this.rejectReady(error);
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    for (const prompt of this.prompts.values()) {
      clearTimeout(prompt.acceptanceTimer);
      if (!prompt.accepted) prompt.reject(error);
      prompt.complete("interrupted");
    }
    this.prompts.clear();
    this.abandonedPrompts.clear();
    this.runs.clear();
    this.promptEventHandlers.clear();
  }
}

function loadSsh2(): typeof import("ssh2") {
  return require("ssh2") as typeof import("ssh2");
}

function resolveRuntimeBundlePath(): string | undefined {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const appPath = app.getAppPath();
  const resourceDirectories = [
    resourcesPath ? join(resourcesPath, "remote-runtime") : undefined,
    join(appPath, "..", "remote-worker", "release"),
    join(process.cwd(), "apps", "desktop", "release", "runtime"),
    join(process.cwd(), "apps", "remote-worker", "release"),
  ].filter((directory): directory is string => Boolean(directory));
  const candidates = [
    process.env.OMNIBUDDY_REMOTE_RUNTIME_BUNDLE,
    resourcesPath ? join(resourcesPath, "remote-runtime", REMOTE_RUNTIME_BUNDLE_NAME) : undefined,
    resourcesPath ? join(resourcesPath, "app.asar", "remote-runtime", REMOTE_RUNTIME_BUNDLE_NAME) : undefined,
    resourcesPath ? join(resourcesPath, REMOTE_RUNTIME_BUNDLE_NAME) : undefined,
    join(appPath, "..", "remote-worker", "release", REMOTE_RUNTIME_BUNDLE_NAME),
    join(process.cwd(), "apps", "desktop", "release", "runtime", REMOTE_RUNTIME_BUNDLE_NAME),
    join(process.cwd(), "apps", "remote-worker", "release", REMOTE_RUNTIME_BUNDLE_NAME),
  ];
  const direct = candidates.find((candidate): candidate is string => typeof candidate === "string" && existsSync(candidate));
  if (direct) return direct;
  const prefix = `omnibuddy-remote-runtime-linux-${process.arch}-`;
  const suffix = `-${REMOTE_RUNTIME_REQUIRED_VERSION}.tar.gz`;
  for (const directory of resourceDirectories) {
    if (!existsSync(directory)) continue;
    const match = readdirSync(directory).find((name) => name.startsWith(prefix) && name.endsWith(suffix));
    if (match) return join(directory, match);
  }
  return undefined;
}

function isRuntimeOutdated(version: string): boolean {
  const comparison = compareRuntimeVersions(version, REMOTE_RUNTIME_REQUIRED_VERSION);
  return comparison !== undefined && comparison < 0;
}

function compareRuntimeVersions(left: string, right: string): number | undefined {
  const parse = (value: string): { core: [number, number, number]; prerelease?: string } | undefined => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u.exec(value.trim());
    if (!match) return undefined;
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      ...(match[4] ? { prerelease: match[4] } : {}),
    };
  };
  const parsedLeft = parse(left);
  const parsedRight = parse(right);
  if (!parsedLeft || !parsedRight) return undefined;
  for (let index = 0; index < parsedLeft.core.length; index += 1) {
    if (parsedLeft.core[index] !== parsedRight.core[index]) {
      return parsedLeft.core[index] < parsedRight.core[index] ? -1 : 1;
    }
  }
  if (parsedLeft.prerelease === parsedRight.prerelease) return 0;
  if (!parsedLeft.prerelease) return 1;
  if (!parsedRight.prerelease) return -1;
  return parsedLeft.prerelease < parsedRight.prerelease ? -1 : 1;
}

function parseStoredHost(value: unknown): StoredHost | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  // Older saved entries used key auth and the worker's `omnibuddy` account.
  const legacyTarget = typeof raw.sshTarget === "string" ? workerSshHost(raw.sshTarget) : "";
  const host: StoredHost = {
    id: typeof raw.id === "string" ? raw.id : "",
    label: typeof raw.label === "string" ? raw.label : "",
    sshTarget: legacyTarget,
    port: typeof raw.port === "number" ? raw.port : 2222,
    authMethod: raw.authMethod === "password" ? "password" : "key",
    username: typeof raw.username === "string" ? raw.username : "omnibuddy",
    ...(typeof raw.passwordEncrypted === "string" ? { passwordEncrypted: raw.passwordEncrypted } : {}),
    ...(typeof raw.clientPublicKey === "string" ? { clientPublicKey: raw.clientPublicKey } : {}),
  } as StoredHost;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(host.id)
    || typeof host.label !== "string"
    || !host.label.trim()
    || host.label.length > 80
    || typeof host.sshTarget !== "string"
    || !/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(host.username)
    || (host.authMethod === "password" && typeof host.passwordEncrypted !== "string")) return undefined;
  try {
    validateSshTarget(host.sshTarget);
    host.port = validPort(host.port);
    return host;
  } catch {
    return undefined;
  }
}

function validateSshTarget(sshTarget: string): void {
  const target = sshTarget;
  const validHost = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(target)
    || /^\[[0-9A-Fa-f:]+\]$/.test(target)
    || /^[0-9A-Fa-f:]+$/.test(target);
  if (!validHost || target.startsWith("-")) {
    throw new Error("容器地址请填写主机名或 IP 地址，不要包含用户名、空格或命令参数。");
  }
}

function validPort(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error("容器 SSH 端口必须是 1 到 65535 之间的整数。");
  }
  return value;
}

function workerSshHost(sshTarget: string): string {
  const separator = sshTarget.lastIndexOf("@");
  return separator >= 0 ? sshTarget.slice(separator + 1) : sshTarget;
}

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > maxLength) {
    throw new Error(`${label}不能为空且长度不能超过 ${maxLength} 个字符。`);
  }
  return value.trim();
}

function requiredSecret(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength || /[\r\n\0]/.test(value)) {
    throw new Error(`${label}不能为空，且不能超过 ${maxLength} 个字符。`);
  }
  return value;
}

function hasSecurePasswordStorage(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;

  // `getSelectedStorageBackend` is not exposed by every Electron runtime that
  // can run this app (for example, older packaged builds). Encryption itself
  // remains the compatibility signal, so only apply the backend restriction
  // when the optional API is actually present.
  const getSelectedStorageBackend = (safeStorage as typeof safeStorage & {
    getSelectedStorageBackend?: () => string;
  }).getSelectedStorageBackend;
  if (typeof getSelectedStorageBackend !== "function") return true;
  return getSelectedStorageBackend.call(safeStorage) !== "basic_text";
}


function requiredSshUsername(value: unknown): string {
  const username = requiredText(value, "SSH 用户名", 64);
  if (!/^[A-Za-z_][A-Za-z0-9._-]*$/.test(username)) throw new Error("SSH 用户名只能包含英文字母、数字、点、下划线和连字符。");
  return username;
}

function sshLoginError(error: Error, authMethod: "key" | "password"): Error {
  const message = error.message;
  if (/All configured authentication methods failed|Authentication failure|Permission denied/i.test(message)) {
    return new Error(authMethod === "password"
      ? "容器拒绝了用户名或密码。请检查客户端填写内容，并确认容器已启用密码登录。"
      : `容器 SSH 拒绝登录。请把 ${appConfig.displayName} 显示的客户端公钥加入容器的 authorized_keys，确认容器已重新启动后再试。`);
  }
  if (/Timed out while waiting for handshake|Timed out while waiting for handshake|connect ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/i.test(message)) {
    return new Error("无法连接容器 SSH。请检查容器是否正在运行、SSH 映射端口是否正确，以及网络或防火墙是否允许访问。");
  }
  return error;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/Permission denied \([^)]*publickey/i.test(message)) {
    return `容器 SSH 拒绝登录。请把 ${appConfig.displayName} 显示的客户端公钥加入容器的 authorized_keys，确认容器已重新启动后再试。`;
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(message)) {
    return "容器 SSH 主机指纹与首次连接时记录的不一致，连接已拒绝。请确认容器是否被重建或替换；如确为你主动重建，可删除并重新添加该远程主机后再连接。";
  }
  if (/ENOENT/.test(message) && /ssh|ssh-keygen/.test(message)) return "没有找到 OpenSSH，请在本机启用或安装 OpenSSH Client。";
  if (/Connection refused|Connection timed out|No route to host|Could not resolve hostname/i.test(message)) {
    return "无法连接容器 SSH。请检查容器是否正在运行、SSH 映射端口是否正确，以及网络或防火墙是否允许访问。";
  }
  return message;
}
