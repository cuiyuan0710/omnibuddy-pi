import type { AgentPrompt, PromptQueueAction } from "./prompt.js";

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
export interface AgentRunRequest extends AgentPrompt {
  sessionId: string;
  requestId: string;
  /** Working directory on the host that owns the session. */
  cwd: string;
  model?: AgentModelSelection;
}

export const AGENT_THINKING_LEVEL_LABELS = {
  off: "关闭",
  minimal: "最少",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
} as const;

export type AgentThinkingLevel = keyof typeof AGENT_THINKING_LEVEL_LABELS;

export const AGENT_THINKING_LEVELS = Object.keys(
  AGENT_THINKING_LEVEL_LABELS,
) as readonly AgentThinkingLevel[];

export function isAgentThinkingLevel(
  value: string,
): value is AgentThinkingLevel {
  return AGENT_THINKING_LEVELS.includes(value as AgentThinkingLevel);
}

export function agentThinkingLevelLabel(level: string): string {
  return isAgentThinkingLevel(level)
    ? AGENT_THINKING_LEVEL_LABELS[level]
    : level;
}

export interface AgentModelSelection {
  providerId: string;
  modelId: string;
  thinkingLevel: AgentThinkingLevel;
}

export interface AgentModelOption {
  providerId: string;
  providerName: string;
  modelId: string;
  name: string;
  imageInput?: boolean;
  supportedThinkingLevels: AgentThinkingLevel[];
}

export interface AgentModelSettings {
  providerId: string;
  modelId: string;
  thinkingLevel: AgentThinkingLevel;
}

export interface ContextUsageInfo {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
  /** Based on retained messages while waiting for fresh usage after compaction. */
  estimated?: boolean;
}

/** Opaque event envelope; payload preserves the provider's full event shape. */
export interface AgentEventEnvelope {
  sessionId: string;
  runId: string;
  /** Present for a run on a remote SSH host. */
  hostId?: string;
  sequence?: number;
  sdkVersion?: string;
  payload: unknown;
}

/** Handle returned as soon as a provider has accepted a turn. */
export interface AgentRunHandle {
  runId: string;
  completion: Promise<AgentRunTerminalStatus>;
  updateQueue(action: PromptQueueAction): Promise<void>;
}

/** Common execution boundary implemented by local and remote Agent adapters. */
export interface AgentRunner {
  startTurn(
    request: AgentRunRequest,
    onEvent: (event: AgentEventEnvelope) => void,
  ): Promise<AgentRunHandle>;
  abort(runId: string): Promise<void>;
}

/** Safe public view of a saved SSH target. */
export interface RemoteHostSummary {
  id: string;
  label: string;
  /** Publicly reachable host name or OpenSSH config alias for the prestarted container. */
  sshTarget: string;
  /** Published SSH port that forwards to port 22 inside the container. */
  port: number;
  authMethod: RemoteHostAuthMethod;
  username: string;
  /** Public half of the local key; the user installs it in the container before connecting. */
  clientPublicKey?: string;
  status: "disconnected" | "connecting" | "connected" | "error" | "unverified";
  error?: string;
  /** Explicit first-use or changed-key approval needed before SSH can proceed. */
  hostKeyVerification?: {
    fingerprint: string;
    changed: boolean;
  };
  /** Status of the OmniBuddy runtime installed inside the remote container. */
  runtimeStatus: RemoteRuntimeStatus;
  /** Version reported by the remote worker, when available. */
  runtimeVersion?: string;
  /** Version required by this desktop client. */
  runtimeRequiredVersion: string;
}

export type RemoteRuntimeStatus = "unknown" | "missing" | "ready" | "update-available" | "installing" | "error";

export interface RemoteRuntimeInstallProgress {
  stage: "checking" | "connecting" | "uploading" | "installing";
  detail: string;
  transferredBytes?: number;
  totalBytes?: number;
  percentage?: number;
}

export interface RemoteRuntimeInstallProgressEvent {
  hostId: string;
  progress: RemoteRuntimeInstallProgress;
}

export type RemoteHostAuthMethod = "key" | "password";

export interface RemoteHostInput {
  label: string;
  sshTarget: string;
  port: number;
  authMethod: RemoteHostAuthMethod;
  username: string;
  /** Only provided for password authentication; never returned in RemoteHostSummary. */
  password?: string;
}

export interface RemoteWorkspaceSummary {
  /** Display name, independent of the worker's UUID directory. */
  name: string;
  /** Absolute path inside the remote worker's configured workspace root. */
  path: string;
}

export interface ModelProviderModel {
  id: string;
  name: string;
  /** Whether a newly created Pi session may select this catalog model. */
  enabled?: boolean;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  imageInput?: boolean;
  thinkingLevelMap?: Partial<Record<AgentThinkingLevel, string | null>>;
  /** Runtime-computed availability, used to seed the editable level selection. */
  supportedThinkingLevels?: AgentThinkingLevel[];
}

export interface ModelProviderSettingsModel extends ModelProviderModel {
  defaultContextWindow?: number;
  defaultMaxTokens?: number;
  contextWindowOverridden?: boolean;
  maxTokensOverridden?: boolean;
}

export interface BuiltinModelLimitsPatch {
  /** A null value removes the override and restores Pi's bundled value. */
  contextWindow?: number | null;
  /** A null value removes the override and restores Pi's bundled value. */
  maxTokens?: number | null;
}

export type ModelSettingsTarget =
  | { kind: "local" }
  | { kind: "remote"; hostId: string };

export interface ModelProviderSettings {
  id: string;
  /** Opaque version of this provider's saved settings, including credential changes. */
  revision?: string;
  name: string;
  custom: boolean;
  configured: boolean;
  apiKeySaved: boolean;
  credentialSaved: boolean;
  baseUrl?: string;
  api?: string;
  /** API formats in this provider's catalog, absent on older SSH workers. */
  modelApis?: string[];
  models: ModelProviderSettingsModel[];
}

export interface ModelProviderInput {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  models: ModelProviderModel[];
  apiKey?: string;
}

export interface ModelUpstreamModelsInput {
  baseUrl: string;
  api: string;
  apiKey?: string;
  /** Reuse the saved credential when editing an existing provider. */
  providerId?: string;
}

export interface ModelUpstreamModelsResult {
  baseUrl: string;
  models: ModelProviderModel[];
}

export interface ModelApiOption {
  id: string;
  label: string;
}

export interface ModelNetworkTestResult {
  reachable: boolean;
  elapsedMs: number;
  statusCode?: number;
  error?: string;
}

export interface ModelRequestTestResult {
  modelId: string;
  elapsedMs: number;
}

/** Cloud writes return the exact saved version so other open fields can stay editable. */
export type ModelSettingsSaveResult = { revision: string } | void;

/** Model configuration operations implemented by the host that owns the Pi runtime. */
export interface ModelSettingsControls {
  listProviders(): Promise<ModelProviderSettings[]>;
  listApis(): Promise<ModelApiOption[]>;
  listUpstreamModels(input: ModelUpstreamModelsInput): Promise<ModelUpstreamModelsResult>;
  setBuiltinModelLimits(providerId: string, modelId: string, limits: BuiltinModelLimitsPatch, revision?: string): Promise<ModelSettingsSaveResult>;
  setModelEnabled(providerId: string, modelId: string, enabled: boolean, revision?: string): Promise<ModelSettingsSaveResult>;
  testNetwork(providerId: string): Promise<ModelNetworkTestResult>;
  testModel(providerId: string, modelId: string): Promise<ModelRequestTestResult>;
  removeCredential(providerId: string, revision?: string): Promise<ModelSettingsSaveResult>;
  saveProviderSettings(providerId: string, baseUrl: string, apiKey?: string, revision?: string): Promise<ModelSettingsSaveResult>;
  addCustomProvider(input: ModelProviderInput): Promise<ModelSettingsSaveResult>;
  updateCustomProvider(input: ModelProviderInput, revision?: string): Promise<ModelSettingsSaveResult>;
  removeCustomProvider(providerId: string, revision?: string): Promise<ModelSettingsSaveResult>;
}

/** Selects the host for each model-settings operation. */
export interface ModelSettingsCapability {
  forTarget(target: ModelSettingsTarget): ModelSettingsControls;
}

export type AgentSkillSource = "builtin" | "user" | "project";

export interface AgentSkillSummary {
  id: string;
  name: string;
  description: string;
  filePath: string;
  source: AgentSkillSource;
  enabled: boolean;
}

export interface AgentSkillsList {
  root: string;
  roots: string[];
  skills: AgentSkillSummary[];
  diagnostics: string[];
}

export interface AgentMcpConfigView {
  globalPath: string;
  text: string;
  error?: string;
}

export type AgentNarrationMode = "auto" | "concise" | "detailed";

export interface AgentToolSettings {
  codemode: { enabled: boolean };
  /** Bundled plugins keyed by Markdown fence language. Absent on older remote workers. */
  plugins?: Record<string, boolean>;
  /** Absent on older remote workers that do not support narration settings. */
  narrationMode?: AgentNarrationMode;
  preamble: string;
  defaultPreamble: string;
}

/** Reads runtime, user, and current-project resources on the Agent host. */
export interface AgentResourceSettingsControls {
  readToolSettings(): Promise<AgentToolSettings>;
  setCodemodeEnabled(enabled: boolean): Promise<void>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<void>;
  setNarrationMode(mode: AgentNarrationMode): Promise<void>;
  setAgentPreamble(preamble: string): Promise<void>;
  /** Lists host Skills and, when supplied, the registered project's Skills. */
  listSkills(projectId?: string): Promise<AgentSkillsList>;
  /** Persists an enabled state for one switchable Skill. */
  setSkillEnabled(skillId: string, enabled: boolean, projectId?: string): Promise<void>;
  readMcpConfig(): Promise<AgentMcpConfigView>;
  saveMcpConfig(text: string): Promise<void>;
  reloadResources(): Promise<void>;
}

/** Selects the host for each resource-settings operation. */
export interface AgentResourceSettingsCapability {
  forTarget(target: ModelSettingsTarget): AgentResourceSettingsControls;
}

/** Direct SSH access to a prestarted remote worker; private keys never cross IPC. */
export interface RemoteHostControls {
  list(): Promise<RemoteHostSummary[]>;
  add(input: RemoteHostInput): Promise<RemoteHostSummary>;
  /** Returns only the public half of this host's locally stored SSH key. */
  publicKey(hostId: string): Promise<string>;
  remove(hostId: string): Promise<void>;
  connect(hostId: string): Promise<RemoteHostSummary>;
  /** Persist an explicitly approved SSH host key using the displayed SHA-256 fingerprint. */
  trustHostKey(hostId: string, fingerprint: string): Promise<RemoteHostSummary>;
  /** Probe the SSH endpoint and report whether the OmniBuddy runtime is installed. */
  inspect(hostId: string): Promise<RemoteHostSummary>;
  /** Install the runtime when it is missing, or upgrade it when an older version is present. */
  installOrUpgrade(hostId: string): Promise<RemoteHostSummary>;
  subscribeInstallProgress(handler: (event: RemoteRuntimeInstallProgressEvent) => void): () => void;
  disconnect(hostId: string): Promise<void>;
  listWorkspaces(hostId: string): Promise<RemoteWorkspaceSummary[]>;
  createWorkspace(hostId: string, name: string): Promise<RemoteWorkspaceSummary>;
}
