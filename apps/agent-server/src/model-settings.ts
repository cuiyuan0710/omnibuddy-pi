import { randomUUID } from "node:crypto";
import type { ModelSettingsControls } from "@omnibuddy/contracts";

/** A single Agent owns the provider files. Serialize read-modify-write operations across clients. */
export function cloudModelSettings(
  settings: ModelSettingsControls,
  onChange: (providerId: string) => Promise<void>,
): ModelSettingsControls {
  const revisions = new Map<string, string>();
  const initial = randomUUID();
  let pending = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }

  function write(providerId: string, revision: string | undefined, operation: () => Promise<unknown>) {
    const id = providerId.trim();
    return enqueue(async () => {
      if (revision != null && revision !== (revisions.get(id) ?? initial)) {
        throw new Error("该服务商的云端版本已变化，请确认最新配置后再保存。");
      }
      await operation();
      const saved = randomUUID();
      revisions.set(id, saved);
      await onChange(id);
      return { revision: saved };
    });
  }

  return {
    listProviders: () => enqueue(async () => (await settings.listProviders()).map((provider) => ({
      ...provider, revision: revisions.get(provider.id) ?? initial,
    }))),
    listApis: () => settings.listApis(),
    listUpstreamModels: (input) => settings.listUpstreamModels(input),
    testNetwork: (id) => settings.testNetwork(id),
    testModel: (id, model) => settings.testModel(id, model),
    setBuiltinModelLimits: (id, model, limits, revision) =>
      write(id, revision, () => settings.setBuiltinModelLimits(id, model, limits)),
    setModelEnabled: (id, model, enabled, revision) =>
      write(id, revision, () => settings.setModelEnabled(id, model, enabled)),
    removeCredential: (id, revision) => write(id, revision, () => settings.removeCredential(id)),
    saveProviderSettings: (id, url, key, revision) =>
      write(id, revision, () => settings.saveProviderSettings(id, url, key)),
    addCustomProvider: (input) => write(input.id, undefined, () => settings.addCustomProvider(input)),
    updateCustomProvider: (input, revision) =>
      write(input.id, revision, () => settings.updateCustomProvider(input)),
    removeCustomProvider: (id, revision) => write(id, revision, () => settings.removeCustomProvider(id)),
  };
}
