import { BrowserWindow, ipcMain } from "electron";
import type {
  BuiltinModelLimitsPatch,
  ModelProviderInput,
  ModelSettingsControls,
  ModelSettingsTarget,
  ModelUpstreamModelsInput,
} from "@omnibuddy/contracts";
import { PiModelSettings } from "@omnibuddy/agent-pi";
import {
  MODEL_SETTINGS_ADD_CUSTOM_PROVIDER_CHANNEL,
  MODEL_SETTINGS_LIST_APIS_CHANNEL,
  MODEL_SETTINGS_LIST_PROVIDERS_CHANNEL,
  MODEL_SETTINGS_LIST_UPSTREAM_MODELS_CHANNEL,
  MODEL_SETTINGS_SET_BUILTIN_MODEL_LIMITS_CHANNEL,
  MODEL_SETTINGS_SET_MODEL_ENABLED_CHANNEL,
  MODEL_SETTINGS_REMOVE_CUSTOM_PROVIDER_CHANNEL,
  MODEL_SETTINGS_REMOVE_CREDENTIAL_CHANNEL,
  MODEL_SETTINGS_SAVE_PROVIDER_SETTINGS_CHANNEL,
  MODEL_SETTINGS_TEST_MODEL_CHANNEL,
  MODEL_SETTINGS_TEST_NETWORK_CHANNEL,
  MODEL_SETTINGS_UPDATE_CUSTOM_PROVIDER_CHANNEL,
} from "../shared/ipc.js";
import { RemoteHostManager } from "./remote-host-manager.js";

function assertOwningWindow(event: Electron.IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Model settings requests require the owning window's main frame");
  }
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空。`);
  return value;
}

function targetOf(value: unknown): ModelSettingsTarget {
  if (!value || typeof value !== "object") throw new Error("模型配置目标无效。");
  const target = value as Record<string, unknown>;
  if (target.kind === "local") return { kind: "local" };
  if (target.kind === "remote") {
    return { kind: "remote", hostId: requiredString(target.hostId, "远程主机 ID") };
  }
  throw new Error("模型配置目标无效。");
}

function controlsFor(
  target: ModelSettingsTarget,
  local: ModelSettingsControls,
  remoteHosts: RemoteHostManager,
): ModelSettingsControls {
  if (target.kind === "remote") return remoteHosts.modelSettings(target.hostId);
  return local;
}

export function registerModelSettingsHandlers(
  agentDir: string,
  remoteHosts: RemoteHostManager,
  invalidateLocalSessions: () => void | Promise<void>,
): void {
  const local = new PiModelSettings(agentDir, invalidateLocalSessions);
  const withControls = (
    event: Electron.IpcMainInvokeEvent,
    target: unknown,
  ): ModelSettingsControls => {
    assertOwningWindow(event);
    return controlsFor(targetOf(target), local, remoteHosts);
  };

  ipcMain.handle(MODEL_SETTINGS_LIST_PROVIDERS_CHANNEL, (event, target: unknown) =>
    withControls(event, target).listProviders());
  ipcMain.handle(MODEL_SETTINGS_LIST_APIS_CHANNEL, (event, target: unknown) =>
    withControls(event, target).listApis());
  ipcMain.handle(MODEL_SETTINGS_LIST_UPSTREAM_MODELS_CHANNEL, (event, target: unknown, input: unknown) =>
    withControls(event, target).listUpstreamModels(input as ModelUpstreamModelsInput));
  ipcMain.handle(MODEL_SETTINGS_SET_BUILTIN_MODEL_LIMITS_CHANNEL, (event, target: unknown, providerId: unknown, modelId: unknown, limits: unknown) =>
    withControls(event, target).setBuiltinModelLimits(
      requiredString(providerId, "服务商 ID"),
      requiredString(modelId, "模型 ID"),
      builtinModelLimitsOf(limits),
    ));
  ipcMain.handle(MODEL_SETTINGS_SET_MODEL_ENABLED_CHANNEL, (event, target: unknown, providerId: unknown, modelId: unknown, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new Error("模型启用状态无效。");
    return withControls(event, target).setModelEnabled(
      requiredString(providerId, "服务商 ID"),
      requiredString(modelId, "模型 ID"),
      enabled,
    );
  });
  ipcMain.handle(MODEL_SETTINGS_TEST_NETWORK_CHANNEL, (event, target: unknown, providerId: unknown) =>
    withControls(event, target).testNetwork(requiredString(providerId, "服务商 ID")));
  ipcMain.handle(MODEL_SETTINGS_TEST_MODEL_CHANNEL, (event, target: unknown, providerId: unknown, modelId: unknown) =>
    withControls(event, target).testModel(
      requiredString(providerId, "服务商 ID"),
      requiredString(modelId, "模型 ID"),
    ));
  ipcMain.handle(MODEL_SETTINGS_REMOVE_CREDENTIAL_CHANNEL, (event, target: unknown, providerId: unknown) =>
    withControls(event, target).removeCredential(requiredString(providerId, "服务商 ID")));
  ipcMain.handle(MODEL_SETTINGS_SAVE_PROVIDER_SETTINGS_CHANNEL, (event, target: unknown, providerId: unknown, baseUrl: unknown, apiKey: unknown) => {
    const controls = withControls(event, target);
    if (typeof baseUrl !== "string") throw new Error("Base URL 格式无效。");
    if (apiKey !== undefined && typeof apiKey !== "string") throw new Error("API Key 格式无效。");
    return controls.saveProviderSettings(
      requiredString(providerId, "服务商 ID"),
      baseUrl,
      typeof apiKey === "string" ? apiKey : undefined,
    );
  });
  ipcMain.handle(MODEL_SETTINGS_ADD_CUSTOM_PROVIDER_CHANNEL, (event, target: unknown, input: unknown) =>
    withControls(event, target).addCustomProvider(input as ModelProviderInput));
  ipcMain.handle(MODEL_SETTINGS_UPDATE_CUSTOM_PROVIDER_CHANNEL, (event, target: unknown, input: unknown) =>
    withControls(event, target).updateCustomProvider(input as ModelProviderInput));
  ipcMain.handle(MODEL_SETTINGS_REMOVE_CUSTOM_PROVIDER_CHANNEL, (event, target: unknown, providerId: unknown) =>
    withControls(event, target).removeCustomProvider(requiredString(providerId, "服务商 ID")));
}

function builtinModelLimitsOf(value: unknown): BuiltinModelLimitsPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("模型参数无效。");
  }
  const input = value as Record<string, unknown>;
  const limits: BuiltinModelLimitsPatch = {};
  for (const field of ["contextWindow", "maxTokens"] as const) {
    if (!Object.hasOwn(input, field)) continue;
    const limit = input[field];
    if (limit !== null && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0)) {
      throw new Error(`${field === "contextWindow" ? "上下文窗口" : "最大输出"}必须是正整数，或留空恢复官方值。`);
    }
    limits[field] = limit as number | null;
  }
  if (Object.keys(limits).length === 0) throw new Error("请至少指定一个模型参数。");
  return limits;
}
