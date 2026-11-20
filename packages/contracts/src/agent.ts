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
  /** Working directory on the host that owns the session. */
  cwd: string;
  prompt: string;
}

/** Opaque event envelope; payload preserves the provider's full event shape. */
export interface AgentEventEnvelope {
  sessionId: string;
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
  name: string;
  /** Absolute path inside the remote worker's /workspaces mount. */
  path: string;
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
  setApiKey(hostId: string, provider: "anthropic" | "openai" | "google" | "openrouter" | "deepseek", apiKey: string): Promise<void>;
}
