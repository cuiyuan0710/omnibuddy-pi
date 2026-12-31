import { ATTACHMENT_METHODS, type AttachmentControls } from "./prompt.js";
import type { AgentResourceSettingsControls, ModelSettingsControls } from "./agent.js";
import type { ConversationEvent, ConversationRun } from "./conversation.js";
import type { WorkspaceFileControls, WorkspaceFileRange, WorkspaceFileScope } from "./files.js";
import type { ConversationControls, ProjectControls, UiRuntime } from "./index.js";

export { parseCloudOrigin } from "./cloud-origin.js";

/** GET /api/environments/{environmentId}/info, stable environment and current process. */
export interface CloudEnvironmentInfo {
  environmentId: string;
  instanceId: string;
  /** V2 supports observable heartbeats and replay-safe writes. */
  protocol?: 2;
  promptAttachments?: boolean;
  editLastTurn?: boolean;
}

/** Container usage. The disk field is present only for a verified project quota. */
export interface CloudEnvironmentUsage {
  environmentId: string;
  cpu: { usedCores: number; limitCores: number };
  memory: { usedBytes: number; limitBytes: number };
  disk?: { usedBytes: number; limitBytes: number };
}

export const CLOUD_HEARTBEAT_MS = 15_000;

export interface CloudWriteRequest {
  requestId: string;
  args: unknown[];
}

// Public HTTP deployments cannot rely on crypto.randomUUID (secure contexts only).
export function newCloudRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The gateway exposes only these host operations. SSH and native dialogs stay on Desktop. */
export interface CloudApi {
  attachments: AttachmentControls;
  files: Omit<WorkspaceFileControls, "watchDirectory" | "revealInFolder" | "openMedia"> & {
    readMediaRange(scope: WorkspaceFileScope, path: string, range: WorkspaceFileRange): Promise<string>;
    prepareMedia(scope: WorkspaceFileScope, path: string, version: string): Promise<string>;
  };
  projects: Required<Pick<ProjectControls, "list" | "openWorkspace" | "rename" | "remove">>;
  conversations: Omit<ConversationControls, "subscribe">;
  models: ModelSettingsControls;
  resources: AgentResourceSettingsControls;
}

// This is also the server allowlist. Never dispatch arbitrary properties of the Pi adapter.
export const CLOUD_METHODS = {
  attachments: ATTACHMENT_METHODS,
  files: ["listDirectory", "readPreview", "readDocumentRange", "readMediaRange", "prepareMedia", "searchFiles", "gitStatus", "gitReview"],
  projects: ["list", "openWorkspace", "rename", "remove"],
  conversations: ["list", "create", "fork", "update", "remove", "history", "readChanges", "previewChanges", "applyChanges", "listModels", "getModelSettings",
    "setModelSettings", "getContextUsage", "compact", "startTurn", "updateQueue", "abort"],
  models: ["listProviders", "listApis", "listUpstreamModels", "setBuiltinModelLimits", "setModelEnabled",
    "testNetwork", "testModel", "removeCredential", "saveProviderSettings", "addCustomProvider",
    "updateCustomProvider", "removeCustomProvider"],
  resources: ["readToolSettings", "setCodemodeEnabled", "setPluginEnabled", "setNarrationMode",
    "setAgentPreamble", "listSkills", "setSkillEnabled", "readMcpConfig", "saveMcpConfig", "reloadResources"],
} as const satisfies { [K in keyof CloudApi]: readonly (keyof CloudApi[K])[] };

export function isCloudMethod(group: string, method: string): group is keyof CloudApi {
  return typeof group === "string" && typeof method === "string" && Object.hasOwn(CLOUD_METHODS, group)
    && (CLOUD_METHODS[group as keyof CloudApi] as readonly string[]).includes(method);
}

// Default new operations to protected writes. Testing a model can incur a charge.
const reads = new Set([
  "attachments/read",
  "files/listDirectory", "files/readPreview", "files/readDocumentRange", "files/readMediaRange", "files/prepareMedia", "files/searchFiles", "files/gitStatus",
  "files/gitReview",
  "projects/list", "conversations/list", "conversations/history", "conversations/readChanges", "conversations/previewChanges", "conversations/listModels",
  "conversations/getModelSettings", "conversations/getContextUsage", "models/listProviders",
  "models/listApis", "models/listUpstreamModels", "models/testNetwork", "resources/readToolSettings",
  "resources/listSkills", "resources/readMcpConfig",
]);

export function isCloudRead(group: string, method: string) {
  return reads.has(`${group}/${method}`);
}

export function isCloudEnvironmentId(id: string) {
  return typeof id === "string" && /^env-[a-z0-9-]{1,58}$/.test(id);
}

export function normalizeRecentEnvironmentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isCloudEnvironmentId))].slice(0, 4);
}

export type CloudChange =
  | { type: "offline"; reason: string }
  | { type: "snapshot"; info: CloudEnvironmentInfo; active: { sessionId: string; run: ConversationRun }[] }
  | { type: "projects"; removedId?: string }
  | { type: "models"; sessionId?: string; providerId?: string }
  | { type: "resources" }
  | { type: "sessions"; projectId?: string; removedId?: string };

export type CloudEvent = CloudChange | { type: "conversation"; event: ConversationEvent };
export type CloudFrame = CloudEvent | { type: "heartbeat" };

export interface CloudEnvironmentControls {
  environmentId: string;
  getUsage(): Promise<CloudEnvironmentUsage>;
  reconnect(): void;
  subscribe(handler: (change: CloudChange) => void): () => void;
}

/** Browser fetch/WebSocket or the corresponding sandboxed Desktop IPC bridge. */
export interface CloudConnection {
  info(): Promise<CloudEnvironmentInfo>;
  getUsage(): Promise<CloudEnvironmentUsage>;
  request(group: string, method: string, args: unknown[]): Promise<unknown>;
  subscribe(handler: (message: CloudEvent) => void): () => void;
}

export type CloudHost = Required<Pick<UiRuntime, "cloud" | "attachments" | "files" | "projects" | "conversations" | "modelSettings" | "resourceSettings">>;

/** A host supplies the gateway. The user can only select a managed environment ID. */
export interface EnvironmentAccess {
  /** Only this ID triggers a connection when the UI mounts. */
  initialId?: string;
  /** Saved shortcuts can be restored without connecting. */
  recentIds?: string[];
  saveRecentIds?(ids: string[]): void;
  connect(environmentId: string): Promise<CloudHost>;
  forget(): void;
}
