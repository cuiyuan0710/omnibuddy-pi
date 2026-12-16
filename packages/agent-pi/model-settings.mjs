import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

const builtinProviderIds = new Set(builtinProviders().map((provider) => provider.id));
const versionedProviderApis = new Set(["openai-completions", "openai-responses"]);

export class PiModelSettings {
  constructor(agentDir, onChange = () => {}) {
    this.agentDir = agentDir;
    this.onChange = onChange;
    this.authPath = join(agentDir, "auth.json");
    this.modelsPath = join(agentDir, "models.json");
    this.modelPrefsPath = join(agentDir, "model-prefs.json");
    this.modelPrefsWriteQueue = Promise.resolve();
  }

  async listProviders() {
    const [runtime, config, modelPrefs] = await Promise.all([
      this.createRuntime(),
      readJson(this.modelsPath),
      readJson(this.modelPrefsPath),
    ]);
    const credentialTypes = new Map((await runtime.listCredentials()).map(({ providerId, type }) => [providerId, type]));
    const configuredProviders = config.providers ?? {};
    const disabledModelsByProvider = objectOrEmpty(modelPrefs.hiddenModels);
    return runtime.getProviders().map((provider) => {
      const models = runtime.getModels(provider.id);
      const configured = configuredProviders[provider.id];
      const disabledModels = new Set(
        Array.isArray(disabledModelsByProvider[provider.id])
          ? disabledModelsByProvider[provider.id].filter((id) => typeof id === "string")
          : [],
      );
      const configuredModelOverrides = objectOrEmpty(configured?.modelOverrides);
      return {
        id: provider.id,
        name: provider.name || provider.id,
        custom: Boolean(configured?.models && isCustomProvider(runtime, provider.id)),
        configured: runtime.getProviderAuthStatus(provider.id).configured,
        credentialSaved: credentialTypes.has(provider.id),
        apiKeySaved: credentialTypes.get(provider.id) === "api_key",
        modelApis: [...new Set(models.map((model) => model.api))],
        ...(typeof configured?.baseUrl === "string" ? { baseUrl: configured.baseUrl } : {}),
        ...(typeof configured?.api === "string"
          ? { api: configured.api }
          : models[0]?.api
            ? { api: models[0].api }
            : {}),
        models: models.map((model) => {
          const builtinModel = getBuiltinModel(provider.id, model.id);
          const override = objectOrEmpty(configuredModelOverrides[model.id]);
          return {
            id: model.id,
            name: model.name || model.id,
            enabled: !disabledModels.has(model.id),
            ...(model.reasoning ? { reasoning: true } : {}),
            ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
            ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
            ...(model.input?.includes("image") ? { imageInput: true } : {}),
            ...(model.thinkingLevelMap
              ? { thinkingLevelMap: { ...model.thinkingLevelMap } }
              : {}),
            supportedThinkingLevels: getSupportedThinkingLevels(model),
            ...(builtinModel ? {
              ...(typeof builtinModel.contextWindow === "number" ? { defaultContextWindow: builtinModel.contextWindow } : {}),
              ...(typeof builtinModel.maxTokens === "number" ? { defaultMaxTokens: builtinModel.maxTokens } : {}),
              contextWindowOverridden: typeof override.contextWindow === "number",
              maxTokensOverridden: typeof override.maxTokens === "number",
            } : {}),
          };
        }),
      };
    });
  }

  async listApis() {
    const runtime = await this.createRuntime();
    const ids = new Set(runtime.getProviders().flatMap((provider) =>
      runtime.getModels(provider.id).map((model) => model.api),
    ));
    return [...ids].sort().map((id) => ({ id, label: id }));
  }

  async listUpstreamModels(input) {
    if (!input || typeof input !== "object") throw new Error("模型获取参数无效。");
    const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : "";
    const api = typeof input.api === "string" ? input.api.trim() : "";
    if (!baseUrl) throw new Error("请填写 Base URL。");
    if (!api) throw new Error("请选择 API 格式。");
    validateUrl(baseUrl);

    const providerId = typeof input.providerId === "string" && input.providerId.trim()
      ? requiredProviderId(input.providerId)
      : undefined;
    const runtime = await this.createRuntime();
    const storedApiKey = providerId
      ? (await runtime.getAuth(providerId))?.auth.apiKey
      : undefined;
    const apiKey = typeof input.apiKey === "string" && input.apiKey.trim()
      ? requiredApiKey(input.apiKey)
      : storedApiKey;
    const upstream = await fetchUpstreamModels({ baseUrl, api, apiKey });
    const catalogModels = [];
    const catalog = new Map();

    for (const id of builtinProviderIds) {
      for (const model of runtime.getModels(id)) {
        if (model.api === api) catalogModels.push(model);
      }
    }
    for (const model of catalogModels) {
      const key = model.id.trim().toLowerCase();
      if (key && !catalog.has(key)) catalog.set(key, model);
    }
    for (const model of catalogModels) {
      for (const key of modelMetadataKeys(model.id)) {
        if (!catalog.has(key)) catalog.set(key, model);
      }
    }

    return {
      baseUrl: upstream.baseUrl,
      models: upstream.models.map((model) => {
        const known = modelMetadataKeys(model.id).map((key) => catalog.get(key)).find(Boolean);
        return {
          id: model.id,
          name: model.name || known?.name || "",
          ...(known?.reasoning ? { reasoning: true } : {}),
          ...(known?.contextWindow ? { contextWindow: known.contextWindow } : {}),
          ...(known?.maxTokens ? { maxTokens: known.maxTokens } : {}),
          ...(known?.input?.includes("image") ? { imageInput: true } : {}),
          ...(known?.thinkingLevelMap
            ? { thinkingLevelMap: { ...known.thinkingLevelMap } }
            : {}),
          ...(known ? { supportedThinkingLevels: getSupportedThinkingLevels(known) } : {}),
        };
      }),
    };
  }

  async setBuiltinModelLimits(providerId, modelId, limits) {
    const id = requiredProviderId(providerId);
    if (typeof modelId !== "string" || !modelId.trim()) throw new Error("模型 ID 不能为空。");
    if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
      throw new Error("模型参数无效。");
    }
    const model = modelId.trim();
    const hasContextWindow = Object.hasOwn(limits, "contextWindow");
    const hasMaxTokens = Object.hasOwn(limits, "maxTokens");
    if (!hasContextWindow && !hasMaxTokens) throw new Error("请至少指定一个模型参数。");
    validateModelLimit(limits.contextWindow, "上下文窗口", hasContextWindow);
    validateModelLimit(limits.maxTokens, "最大输出", hasMaxTokens);

    const runtime = await this.createRuntime();
    if (!builtinProviderIds.has(id) || !getBuiltinModel(id, model) || !runtime.getModel(id, model)) {
      throw new Error("只能编辑内置服务商目录中的模型。");
    }

    const config = await readJson(this.modelsPath);
    const providers = objectOrEmpty(config.providers);
    const provider = objectOrEmpty(providers[id]);
    const overrides = objectOrEmpty(provider.modelOverrides);
    const override = objectOrEmpty(overrides[model]);
    updateModelLimit(override, limits, "contextWindow");
    updateModelLimit(override, limits, "maxTokens");

    if (Object.keys(override).length > 0) overrides[model] = override;
    else delete overrides[model];
    if (Object.keys(overrides).length > 0) provider.modelOverrides = overrides;
    else delete provider.modelOverrides;
    if (Object.keys(provider).length > 0) providers[id] = provider;
    else delete providers[id];

    await writeJson(this.modelsPath, { ...config, providers });
    await this.onChange();
  }

  async setModelEnabled(providerId, modelId, enabled) {
    const id = requiredProviderId(providerId);
    if (typeof modelId !== "string" || !modelId.trim()) throw new Error("模型 ID 不能为空。");
    if (typeof enabled !== "boolean") throw new Error("模型启用状态无效。");

    const model = modelId.trim();
    const runtime = await this.createRuntime();
    if (!runtime.getModel(id, model)) {
      throw new Error("找不到要切换的模型。");
    }

    await this.updateHiddenModels(id, [{ id: model, enabled }]);
    await this.onChange();
  }

  async testNetwork(providerId) {
    const id = requiredProviderId(providerId);
    const runtime = await this.createRuntime();
    const model = runtime.getModels(id)[0];
    if (!model) throw new Error("该服务商没有可用于网络检测的模型地址。");
    const endpoint = new URL(model.baseUrl);
    if (
      (endpoint.protocol !== "http:" && endpoint.protocol !== "https:")
      || endpoint.username
      || endpoint.password
    ) {
      throw new Error("服务商地址必须是无内嵌凭证的 HTTP(S) 地址。");
    }
    const startedAt = Date.now();
    try {
      const response = await fetch(endpoint, {
        method: "HEAD",
        redirect: "manual",
        signal: AbortSignal.timeout(8_000),
      });
      return {
        reachable: true,
        elapsedMs: Date.now() - startedAt,
        statusCode: response.status,
      };
    } catch (error) {
      return {
        reachable: false,
        elapsedMs: Date.now() - startedAt,
        error: error?.name === "TimeoutError" ? "连接超时" : "无法建立网络连接",
      };
    }
  }

  async testModel(providerId, modelId) {
    const id = requiredProviderId(providerId);
    if (typeof modelId !== "string" || !modelId.trim()) throw new Error("模型 ID 不能为空。");
    const runtime = await this.createRuntime();
    const model = (await runtime.getAvailable(id)).find((candidate) => candidate.id === modelId);
    if (!model) throw new Error("该模型不可用，请检查服务商凭证。");

    const startedAt = Date.now();
    const result = await runtime.completeSimple(model, {
      messages: [{ role: "user", content: "Reply with OK.", timestamp: Date.now() }],
    }, {
      maxTokens: 1,
      maxRetries: 0,
      timeoutMs: 15_000,
    });
    const elapsedMs = Date.now() - startedAt;
    if (result.stopReason === "error" || result.stopReason === "aborted") {
      throw new Error(result.errorMessage || "服务商请求失败。");
    }
    return { modelId: model.id, elapsedMs };
  }

  async writeApiKey(providerId, apiKey) {
    const id = requiredProviderId(providerId);
    const key = requiredApiKey(apiKey);
    const runtime = await this.createRuntime();
    requireProvider(runtime, id);
    const auth = await readJson(this.authPath);
    auth[id] = { type: "api_key", key };
    await writeJson(this.authPath, auth);
  }

  async removeCredential(providerId) {
    const id = requiredProviderId(providerId);
    const runtime = await this.createRuntime();
    requireProvider(runtime, id);
    await runtime.logout(id);
    await this.onChange();
  }

  async saveProviderSettings(providerId, baseUrl, apiKey) {
    const id = requiredProviderId(providerId);
    const url = baseUrl.trim();
    const key = typeof apiKey === "string" && apiKey.trim()
      ? requiredApiKey(apiKey)
      : undefined;
    const runtime = await this.createRuntime();
    requireProvider(runtime, id);
    if (url) validateUrl(url);
    const model = runtime.getModels(id)[0];
    const effectiveBaseUrl = url
      ? await resolveBaseUrlForSave(
        url,
        model?.api,
        key || (await runtime.getAuth(id))?.auth.apiKey,
      )
      : "";
    const config = await readJson(this.modelsPath);
    const providers = objectOrEmpty(config.providers);
    const provider = objectOrEmpty(providers[id]);
    if (effectiveBaseUrl) provider.baseUrl = effectiveBaseUrl;
    else delete provider.baseUrl;
    if (Object.keys(provider).length) providers[id] = provider;
    else delete providers[id];
    await writeJson(this.modelsPath, { ...config, providers });
    if (key) {
      const auth = await readJson(this.authPath);
      auth[id] = { type: "api_key", key };
      await writeJson(this.authPath, auth);
    }
    await this.onChange();
  }

  async addCustomProvider(input) {
    const provider = validateProviderInput(input);
    const runtime = await this.createRuntime();
    if (runtime.getProvider(provider.id)) throw new Error("该服务商 ID 已存在。");
    const config = await readJson(this.modelsPath);
    const providers = objectOrEmpty(config.providers);
    if (Object.hasOwn(providers, provider.id)) throw new Error("该服务商 ID 已存在。");
    providers[provider.id] = providerConfig(provider);
    await writeJson(this.modelsPath, { ...config, providers });
    await this.updateHiddenModels(provider.id, provider.models.map((model) => ({
      id: model.id,
      enabled: model.enabled ?? false,
    })));
    if (provider.apiKey) await this.writeApiKey(provider.id, provider.apiKey);
    await this.onChange();
  }

  async updateCustomProvider(input) {
    const provider = validateProviderInput(input);
    const runtime = await this.createRuntime();
    const current = runtime.getProvider(provider.id);
    if (!current || !isCustomProvider(runtime, provider.id)) {
      throw new Error("找不到可编辑的自定义服务商。");
    }
    const config = await readJson(this.modelsPath);
    const providers = objectOrEmpty(config.providers);
    const existingModelIds = new Set(runtime.getModels(provider.id).map((model) => model.id));
    providers[provider.id] = {
      ...objectOrEmpty(providers[provider.id]),
      ...providerConfig(provider),
    };
    await writeJson(this.modelsPath, { ...config, providers });
    await this.updateHiddenModels(provider.id, provider.models.map((model) => ({
      id: model.id,
      enabled: model.enabled ?? (existingModelIds.has(model.id) ? undefined : false),
    })));
    if (provider.apiKey) await this.writeApiKey(provider.id, provider.apiKey);
    await this.onChange();
  }

  async removeCustomProvider(providerId) {
    const id = requiredProviderId(providerId);
    const runtime = await this.createRuntime();
    if (!runtime.getProvider(id) || !isCustomProvider(runtime, id)) {
      throw new Error("找不到可删除的自定义服务商。");
    }
    const auth = await readJson(this.authPath);
    delete auth[id];
    const config = await readJson(this.modelsPath);
    const providers = objectOrEmpty(config.providers);
    delete providers[id];
    await writeJson(this.authPath, auth);
    await writeJson(this.modelsPath, { ...config, providers });
    await this.removeHiddenModels(id);
    await this.onChange();
  }

  async updateHiddenModels(providerId, modelStates) {
    const operation = this.modelPrefsWriteQueue.then(async () => {
      const prefs = await readJson(this.modelPrefsPath);
      const hiddenModels = objectOrEmpty(prefs.hiddenModels);
      const disabledModels = new Set(
        Array.isArray(hiddenModels[providerId])
          ? hiddenModels[providerId].filter((modelId) => typeof modelId === "string")
          : [],
      );

      for (const { id, enabled } of modelStates) {
        if (enabled === undefined) continue;
        if (enabled) disabledModels.delete(id);
        else disabledModels.add(id);
      }

      if (disabledModels.size > 0) hiddenModels[providerId] = [...disabledModels].sort();
      else delete hiddenModels[providerId];
      await writeJson(this.modelPrefsPath, { ...prefs, hiddenModels });
    });
    this.modelPrefsWriteQueue = operation.catch(() => {});
    await operation;
  }

  async removeHiddenModels(providerId) {
    const operation = this.modelPrefsWriteQueue.then(async () => {
      const prefs = await readJson(this.modelPrefsPath);
      const hiddenModels = objectOrEmpty(prefs.hiddenModels);
      delete hiddenModels[providerId];
      await writeJson(this.modelPrefsPath, { ...prefs, hiddenModels });
    });
    this.modelPrefsWriteQueue = operation.catch(() => {});
    await operation;
  }

  async createRuntime() {
    await mkdir(this.agentDir, { recursive: true });
    const runtime = await ModelRuntime.create({
      authPath: this.authPath,
      modelsPath: this.modelsPath,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    await runtime.refresh({ allowNetwork: false });
    return runtime;
  }
}

/** Create a Pi model runtime with the model visibility policy used by new sessions. */
export async function createAgentModelRuntime(agentDir, { includeDisabled = false } = {}) {
  const settings = new PiModelSettings(agentDir);
  const runtime = await settings.createRuntime();
  if (includeDisabled) return runtime;

  const config = await readJson(settings.modelPrefsPath);
  const hiddenModelsByProvider = objectOrEmpty(config.hiddenModels);
  const disabledModels = new Set();
  for (const [providerId, modelIds] of Object.entries(hiddenModelsByProvider)) {
    for (const modelId of Array.isArray(modelIds) ? modelIds : []) {
      if (typeof modelId === "string") disabledModels.add(`${providerId}\0${modelId}`);
    }
  }
  return withDisabledModels(runtime, disabledModels);
}

function withDisabledModels(runtime, disabledModels) {
  const isDisabled = (model) => Boolean(model && disabledModels.has(`${model.provider}\0${model.id}`));
  const filterModels = (models) => models.filter((model) => !isDisabled(model));
  const filterProvider = (provider) => {
    if (!provider) return provider;
    return new Proxy(provider, {
      get(target, property) {
        if (property === "getModels") return () => filterModels(target.getModels());
        if (property === "getAllModels" && typeof target.getAllModels === "function") {
          return () => filterModels(target.getAllModels());
        }
        if (property === "filterModels" && typeof target.filterModels === "function") {
          return (models, credential) => filterModels(target.filterModels(models, credential));
        }
        if (property === "filterAllModels" && typeof target.filterAllModels === "function") {
          return (models, credential) => filterModels(target.filterAllModels(models, credential));
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  const overrides = {
    getProviders: () => runtime.getProviders().map(filterProvider),
    getProvider: (providerId) => filterProvider(runtime.getProvider(providerId)),
    getModels: (providerId) => filterModels(runtime.getModels(providerId)),
    getModel: (providerId, modelId) => {
      const model = runtime.getModel(providerId, modelId);
      return isDisabled(model) ? undefined : model;
    },
    getModelsOfType: (type, providerId) => filterModels(runtime.getModelsOfType(type, providerId)),
    getModelOfType: (type, providerId, modelId) => {
      const model = runtime.getModelOfType(type, providerId, modelId);
      return isDisabled(model) ? undefined : model;
    },
    getAllModels: (providerId) => filterModels(runtime.getAllModels(providerId)),
    getAvailable: async (providerId, options) => filterModels(await runtime.getAvailable(providerId, options)),
    getAvailableOfType: async (type, providerId, options) => filterModels(await runtime.getAvailableOfType(type, providerId, options)),
    getAllAvailable: async (providerId, options) => filterModels(await runtime.getAllAvailable(providerId, options)),
    getAvailableSnapshot: () => filterModels(runtime.getAvailableSnapshot()),
    getPhysicalModel: (providerId, modelId) => {
      const model = runtime.getPhysicalModel(providerId, modelId);
      return isDisabled(model) ? undefined : model;
    },
    resolveModel: async (model, ...args) => {
      if (isDisabled(model)) throw new Error(`模型 ${model.provider}/${model.id} 已关闭。`);
      const resolved = await runtime.resolveModel(model, ...args);
      assertEnabledModel(resolved.model, isDisabled);
      return resolved;
    },
    stream: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.stream(model, ...args);
    },
    complete: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.complete(model, ...args);
    },
    streamSimple: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.streamSimple(model, ...args);
    },
    completeSimple: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.completeSimple(model, ...args);
    },
    streamDeferred: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.streamDeferred(model, ...args);
    },
    fetchDeferred: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.fetchDeferred(model, ...args);
    },
    cancelDeferred: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.cancelDeferred(model, ...args);
    },
    generateImages: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.generateImages(model, ...args);
    },
    classify: (model, ...args) => {
      assertEnabledModel(model, isDisabled);
      return runtime.classify(model, ...args);
    },
  };

  return new Proxy(runtime, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return overrides[property];
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function assertEnabledModel(model, isDisabled) {
  if (isDisabled(model)) throw new Error(`模型 ${model.provider}/${model.id} 已关闭。`);
}

function providerConfig(provider) {
  return {
    name: provider.name,
    baseUrl: provider.baseUrl,
    api: provider.api,
    models: provider.models.map((model) => ({
      id: model.id,
      ...(model.name ? { name: model.name } : {}),
      api: provider.api,
      ...(model.reasoning ? { reasoning: true } : {}),
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
      input: model.imageInput ? ["text", "image"] : ["text"],
      ...(model.thinkingLevelMap
        ? { thinkingLevelMap: model.thinkingLevelMap }
        : {}),
    })),
  };
}

function validateProviderInput(value) {
  if (!value || typeof value !== "object") throw new Error("服务商配置无效。");
  const id = requiredProviderId(value.id);
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const baseUrl = typeof value.baseUrl === "string" ? value.baseUrl.trim() : "";
  const api = typeof value.api === "string" ? value.api.trim() : "";
  validateUrl(baseUrl);
  if (!api) throw new Error("API 格式不能为空。");
  if (!Array.isArray(value.models)) {
    throw new Error("至少添加一个模型。");
  }
  const modelRows = value.models.map((model) => {
    if (!model || typeof model !== "object" || Array.isArray(model)) {
      throw new Error("模型配置无效。");
    }
    if (typeof model.id !== "string") throw new Error("模型 ID 必须是字符串。");
    return { model, id: model.id.trim() };
  }).filter(({ id }) => id);
  if (modelRows.length === 0) throw new Error("至少添加一个模型。");

  const seen = new Set();
  const models = modelRows.map(({ model, id: modelId }) => {
    if (seen.has(modelId)) throw new Error("模型 ID 不能重复。");
    seen.add(modelId);
    return {
      id: modelId,
      ...(typeof model.enabled === "boolean" ? { enabled: model.enabled } : {}),
      ...(typeof model.name === "string" && model.name.trim() ? { name: model.name.trim() } : {}),
      ...(model.reasoning === true ? { reasoning: true } : {}),
      ...(positiveNumber(model.contextWindow) ? { contextWindow: model.contextWindow } : {}),
      ...(positiveNumber(model.maxTokens) ? { maxTokens: model.maxTokens } : {}),
      ...(model.imageInput === true ? { imageInput: true } : {}),
      ...(model.reasoning === true && isThinkingLevelMap(model.thinkingLevelMap)
        ? { thinkingLevelMap: model.thinkingLevelMap }
        : {}),
    };
  });
  return {
    id,
    name: name || id,
    baseUrl,
    api,
    models,
    ...(typeof value.apiKey === "string" && value.apiKey.trim()
      ? { apiKey: requiredApiKey(value.apiKey) }
      : {}),
  };
}

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isThinkingLevelMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(
    (mapped) => typeof mapped === "string" || mapped === null,
  );
}

function validateModelLimit(value, label, provided) {
  if (!provided || value === null) return;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label}必须是正整数，或留空恢复官方值。`);
  }
}

function updateModelLimit(override, limits, field) {
  if (!Object.hasOwn(limits, field)) return;
  if (limits[field] === null) delete override[field];
  else override[field] = limits[field];
}

function validateUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Base URL 必须是有效的 HTTP(S) 地址。");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:")
    || !url.hostname
    || url.username
    || url.password
  ) {
    throw new Error("Base URL 必须是有效且不包含凭证的 HTTP(S) 地址。");
  }
}

async function fetchUpstreamModels({ baseUrl, api, apiKey }) {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/u, "");
  const candidates = [normalizedBaseUrl];
  if (versionedProviderApis.has(api)) {
    const parsed = new URL(normalizedBaseUrl);
    if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      candidates.push(appendUrlPath(normalizedBaseUrl, "/v1"));
    }
  }

  let lastError;
  for (const candidate of candidates) {
    try {
      return {
        baseUrl: candidate,
        models: await requestUpstreamModels(candidate, api, apiKey),
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function requestUpstreamModels(baseUrl, api, apiKey) {
  const headers = api.startsWith("anthropic")
    ? { "anthropic-version": "2023-06-01", ...(apiKey ? { "x-api-key": apiKey } : {}) }
    : apiKey
      ? { Authorization: `Bearer ${apiKey}` }
      : {};
  const response = await fetch(appendUrlPath(baseUrl, "/models"), {
    headers,
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`上游 /models 返回 HTTP ${response.status}。`);

  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error("上游 /models 没有返回 JSON，请检查 Base URL 和 API 格式。");
  }
  const entries = Array.isArray(body)
    ? body
    : body && typeof body === "object" && Array.isArray(body.data)
      ? body.data
      : body && typeof body === "object" && Array.isArray(body.models)
        ? body.models
        : undefined;
  if (!entries) throw new Error("上游 /models 返回的内容不是模型列表，请检查 Base URL 和 API 格式。");

  const seen = new Set();
  return entries.flatMap((entry) => {
    const rawId = typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof entry.id === "string"
        ? entry.id
        : "";
    const id = rawId.trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const name = typeof entry === "object" && typeof entry.name === "string"
      ? entry.name.trim()
      : "";
    return [{ id, name }];
  });
}

function appendUrlPath(baseUrl, suffix) {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}${suffix}`;
  return url.toString().replace(/\/$/u, "");
}

function modelMetadataKeys(id) {
  const keys = new Set([id.trim().toLowerCase()]);
  const tail = id.trim().toLowerCase().split("/").pop();
  if (tail && tail !== id.trim().toLowerCase()) keys.add(tail);
  for (const candidate of [...keys]) {
    const undated = candidate.replace(/[-_.]?(?:19|20)\d{6}$/u, "").replace(/[-_.]?\d{6}$/u, "");
    if (undated && undated !== candidate) keys.add(undated);
  }
  return [...keys];
}

async function resolveBaseUrlForSave(baseUrl, api, apiKey) {
  const normalized = baseUrl.replace(/\/+$/u, "");
  if (!versionedProviderApis.has(api) || !apiKey) return normalized;

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return normalized;
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) return normalized;

  const candidates = [normalized, `${normalized}/v1`];
  const results = await Promise.allSettled(candidates.map(async (candidate) => {
    const response = await fetch(`${candidate}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return false;
    try {
      const body = await response.json();
      return Array.isArray(body)
        || Boolean(body && typeof body === "object" && (
          Array.isArray(body.data) || Array.isArray(body.models)
        ));
    } catch {
      return false;
    }
  }));

  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled" && result.value) return candidates[index];
  }
  return normalized;
}

function requiredProviderId(value) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]*$/iu.test(value.trim())) {
    throw new Error("服务商 ID 只能包含字母、数字、下划线和连字符。");
  }
  return value.trim();
}

function requiredApiKey(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 4096 || /[\r\n\0]/u.test(value)) {
    throw new Error("API Key 不能为空或包含无效字符。");
  }
  return value.trim();
}

function requireProvider(runtime, providerId) {
  if (!runtime.getProvider(providerId)) throw new Error("找不到该模型服务商。");
}

function isCustomProvider(runtime, providerId) {
  return !builtinProviderIds.has(providerId) && !runtime.getRegisteredNativeProvider(providerId);
}

function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function readJson(path) {
  try {
    const value = JSON.parse(stripJsonComments((await readFile(path, "utf8")).replace(/^\uFEFF/u, "")));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("模型配置文件格式无效。");
    }
    return value;
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
}

function stripJsonComments(source) {
  let output = "";
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (lineComment) {
      if (char === "\n" || char === "\r") {
        lineComment = false;
        output += char;
      } else {
        output += " ";
      }
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        output += "  ";
        index += 1;
        blockComment = false;
      } else {
        output += char === "\n" || char === "\r" ? char : " ";
      }
      continue;
    }
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") {
      inString = true;
      output += char;
    } else if (char === "/" && next === "/") {
      output += "  ";
      index += 1;
      lineComment = true;
    } else if (char === "/" && next === "*") {
      output += "  ";
      index += 1;
      blockComment = true;
    } else {
      output += char;
    }
  }
  return output;
}

async function writeJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}
