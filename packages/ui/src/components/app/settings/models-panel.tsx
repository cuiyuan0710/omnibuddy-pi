import type {
  AgentThinkingLevel,
  ModelApiOption,
  ModelProviderInput,
  ModelProviderModel,
  ModelProviderSettings,
  ModelProviderSettingsModel,
  ModelSettingsControls,
  ModelSettingsTarget,
  ModelUpstreamModelsInput,
  ModelUpstreamModelsResult,
  RemoteHostSummary,
  UiRuntime,
} from "@omnibuddy/contracts";
import {
  AGENT_THINKING_LEVELS as thinkingLevels,
  agentThinkingLevelLabel,
  isAgentThinkingLevel,
} from "@omnibuddy/contracts";
import { NumberField } from "@base-ui/react/number-field";
import {
  CircleCheck,
  Ellipsis,
  Gauge,
  KeyRound,
  Minus,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
  Wifi,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { userFacingError } from "@/lib/user-facing-error";

interface ModelsPanelProps {
  runtime: UiRuntime;
  targetKey: string;
  onTargetChange: (targetKey: string) => void;
  onModelsChanged: () => void;
}

interface PendingRemoval {
  kind: "credential" | "provider";
  targetKey: string;
  targetName: string;
  provider: ModelProviderSettings;
}

const EMPTY_MODEL: ModelProviderModel = { id: "", name: "", enabled: false };
const CUSTOM_PROVIDER_VALUE = "__custom_provider__";
const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:")
      && Boolean(url.hostname)
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
};
const optionalBaseUrlSchema = z.string().trim().refine(
  (value) => value === "" || isHttpUrl(value),
  "请输入有效的 HTTP(S) 地址。",
);
const apiKeySchema = z.string()
  .max(4096, "API Key 不能超过 4096 个字符。")
  .refine((value) => !/[\r\n\0]/u.test(value), "API Key 不能包含换行。");
const positiveTokenCountSchema = z.string().trim()
  .regex(/^[1-9]\d*$/u, "请输入正整数。")
  .refine((value) => Number.isSafeInteger(Number(value)), "数值超出支持范围。")
  .transform(Number);
const builtinModelLimitsSchema = z.object({
  contextWindow: positiveTokenCountSchema.optional(),
  maxTokens: positiveTokenCountSchema.optional(),
});
const builtinProviderSettingsSchema = z.object({
  baseUrl: optionalBaseUrlSchema,
  apiKey: apiKeySchema.optional(),
});
const customModelSchema = z.object({
  id: z.string().trim().min(1, "请输入模型 ID。"),
  name: z.string().trim(),
  enabled: z.boolean().default(false),
  reasoning: z.boolean().optional(),
  contextWindow: z.number().finite("上下文窗口必须是有效数字。").positive("上下文窗口必须大于 0。").optional(),
  maxTokens: z.number().finite("最大输出必须是有效数字。").positive("最大输出必须大于 0。").optional(),
  imageInput: z.boolean().optional(),
  thinkingLevelMap: z.record(z.string(), z.string().nullable()).optional()
    .refine((map) => !map || Object.keys(map).every(isAgentThinkingLevel)),
  supportedThinkingLevels: z.array(z.string().refine(isAgentThinkingLevel)).optional(),
});
const customProviderSchema = z.object({
  id: z.string().trim()
    .min(1, "请输入服务商 ID。")
    .regex(/^[a-z0-9][a-z0-9_-]*$/iu, "ID 只能包含字母、数字、下划线和连字符。"),
  name: z.string().trim(),
  baseUrl: z.string().trim().refine(
    (value) => isHttpUrl(value),
    "请输入有效的 HTTP(S) 地址。",
  ),
  api: z.string().trim().min(1, "请选择 API 格式。"),
  apiKey: apiKeySchema.optional(),
  models: z.array(z.object({
    id: z.string().trim(),
    name: z.string().default(""),
    enabled: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    contextWindow: z.number().finite("上下文窗口必须是有效数字。").positive("上下文窗口必须大于 0。").optional(),
    maxTokens: z.number().finite("最大输出必须是有效数字。").positive("最大输出必须大于 0。").optional(),
    imageInput: z.boolean().optional(),
    thinkingLevelMap: z.record(z.string(), z.string().nullable()).optional()
      .refine((map) => !map || Object.keys(map).every(isAgentThinkingLevel)),
    supportedThinkingLevels: z.array(z.string().refine(isAgentThinkingLevel)).optional(),
  })),
}).superRefine((provider, context) => {
  if (!provider.models.some((model) => model.id)) {
    context.addIssue({
      code: "custom",
      path: ["models"],
      message: "至少自动获取或添加一个模型。",
    });
  }
  const firstIndexById = new Map<string, number>();
  provider.models.forEach((model, index) => {
    if (!model.id) return;
    const previousIndex = firstIndexById.get(model.id);
    if (previousIndex !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["models", index, "id"],
        message: "模型 ID 不能重复。",
      });
    } else {
      firstIndexById.set(model.id, index);
    }
  });
});

function mergeFetchedModels(
  existingModels: readonly ModelProviderModel[],
  fetchedModels: readonly ModelProviderModel[],
): ModelProviderModel[] {
  const fetchedById = new Map(fetchedModels.map((model) => [model.id.trim(), model]));
  const importedIds = new Set<string>();
  const merged = existingModels.flatMap((model) => {
    const id = model.id.trim();
    if (!id) return [];
    const fetched = fetchedById.get(id);
    if (!fetched) return [{ ...model, id }];
    importedIds.add(id);
    return [{
      ...fetched,
      ...model,
      id,
      name: model.name.trim() ? model.name : fetched.name,
      enabled: model.enabled ?? fetched.enabled ?? false,
      reasoning: model.reasoning ?? fetched.reasoning,
      contextWindow: model.contextWindow ?? fetched.contextWindow,
      maxTokens: model.maxTokens ?? fetched.maxTokens,
      imageInput: model.imageInput ?? fetched.imageInput,
    }];
  });

  for (const model of fetchedModels) {
    const id = model.id.trim();
    if (!id || importedIds.has(id)) continue;
    importedIds.add(id);
    merged.push({ ...model, id, enabled: model.enabled ?? false });
  }
  return merged;
}

function targetFromKey(targetKey: string): ModelSettingsTarget {
  return targetKey === "local"
    ? { kind: "local" }
    : { kind: "remote", hostId: targetKey.slice("remote:".length) };
}

function controlsFor(runtime: UiRuntime, targetKey: string): ModelSettingsControls | undefined {
  return runtime.modelSettings?.forTarget(targetFromKey(targetKey));
}

function isRemoteTarget(targetKey: string): boolean {
  return targetKey.startsWith("remote:");
}

function modelSettingsSavedMessage(targetKey: string): string {
  return isRemoteTarget(targetKey) ? "SSH 主机模型设置已保存" : "本机模型设置已保存";
}

function modelSettingsSaveFailedMessage(targetKey: string): string {
  return isRemoteTarget(targetKey) ? "SSH 主机模型设置保存失败" : "本机模型设置保存失败";
}

function fetchModelsForTarget(
  runtime: UiRuntime,
  targetKey: string,
  input: ModelUpstreamModelsInput,
): Promise<ModelUpstreamModelsResult> {
  const controls = controlsFor(runtime, targetKey);
  if (!controls) return Promise.reject(new Error("模型设置暂不可用。"));
  return controls.listUpstreamModels(input);
}

function hostTargetKey(hostId: string): string {
  return `remote:${hostId}`;
}

function isHostReady(host: RemoteHostSummary): boolean {
  return host.status === "connected" && host.runtimeStatus === "ready";
}

function providerDisplayName(provider: ModelProviderSettings): string {
  return provider.custom ? provider.id : provider.name;
}

function isConfiguredProvider(provider: ModelProviderSettings): boolean {
  return provider.configured
    || provider.custom
    || provider.credentialSaved
    || Boolean(provider.baseUrl);
}

export function ModelsPanel({ runtime, targetKey, onTargetChange, onModelsChanged }: ModelsPanelProps) {
  const [hosts, setHosts] = useState<RemoteHostSummary[]>([]);
  const [hostsLoaded, setHostsLoaded] = useState(false);
  const [providersByTarget, setProvidersByTarget] = useState<Record<string, ModelProviderSettings[]>>({});
  const [apiOptionsByTarget, setApiOptionsByTarget] = useState<Record<string, ModelApiOption[]>>({});
  const [loadingTargets, setLoadingTargets] = useState<Record<string, boolean>>({});
  const [groupErrors, setGroupErrors] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [selectionDismissed, setSelectionDismissed] = useState(false);
  const [draft, setDraft] = useState<ModelProviderInput>(emptyProvider);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refreshGenerationRef = useRef<Record<string, number>>({});
  const [testingKeys, setTestingKeys] = useState<Record<string, boolean>>({});
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);

  const providers = providersByTarget[targetKey] ?? [];
  const apiOptions = apiOptionsByTarget[targetKey] ?? [];
  const selectedProvider = providers.find((provider) => provider.id === selectedId);
  const selectedHost = hosts.find((host) => hostTargetKey(host.id) === targetKey);
  const targetAvailable = targetKey === "local" || Boolean(selectedHost && isHostReady(selectedHost));
  const providerSearchItems = [...providers.map((provider) => provider.id), CUSTOM_PROVIDER_VALUE];
  const providerLabel = (value: string) => value === CUSTOM_PROVIDER_VALUE
    ? "自定义服务商"
    : providers.find((provider) => provider.id === value)?.name ?? value;

  useEffect(() => {
    let current = true;
    if (!runtime.remoteHosts) {
      setHosts([]);
      setHostsLoaded(true);
      return () => {
        current = false;
      };
    }

    setHostsLoaded(false);
    void runtime.remoteHosts.list().then((result) => {
      if (current) setHosts(result);
    }).catch((reason: unknown) => {
      if (current) {
        setHosts([]);
        toast.error("远程主机列表加载失败", { description: errorMessage(reason) });
      }
    }).finally(() => {
      if (current) setHostsLoaded(true);
    });
    return () => {
      current = false;
    };
  }, [runtime.remoteHosts]);

  useEffect(() => {
    if (!hostsLoaded) return;
    if (targetKey.startsWith("remote:") && !hosts.some(
      (host) => hostTargetKey(host.id) === targetKey && isHostReady(host),
    )) {
      onTargetChange("local");
      setSelectedId(null);
      setAdding(false);
    }
  }, [hosts, hostsLoaded, onTargetChange, targetKey]);

  useEffect(() => {
    if (!runtime.modelSettings || !hostsLoaded) return;
    let current = true;
    const targetKeys = [
      "local",
      ...hosts.filter(isHostReady).map((host) => hostTargetKey(host.id)),
    ];

    setLoadingTargets((previous) => ({
      ...previous,
      ...Object.fromEntries(targetKeys.map((key) => [key, true])),
    }));

    void Promise.all(targetKeys.map(async (key) => {
      try {
        const controls = controlsFor(runtime, key);
        if (!controls) return { key, providers: [] as ModelProviderSettings[], apis: [] as ModelApiOption[], error: "" };
        const [result, apis] = await Promise.all([controls.listProviders(), controls.listApis()]);
        return { key, providers: result, apis, error: "" };
      } catch (reason) {
        return {
          key,
          providers: [] as ModelProviderSettings[],
          apis: [] as ModelApiOption[],
          error: errorMessage(reason),
        };
      }
    })).then((results) => {
      if (!current) return;
      setProvidersByTarget((previous) => ({
        ...previous,
        ...Object.fromEntries(results.map(({ key, providers: result }) => [key, result])),
      }));
      setApiOptionsByTarget((previous) => ({
        ...previous,
        ...Object.fromEntries(results.map(({ key, apis }) => [key, apis])),
      }));
      setGroupErrors((previous) => ({
        ...previous,
        ...Object.fromEntries(results.map(({ key, error: groupError }) => [key, groupError])),
      }));
      for (const result of results) {
        if (result.error) {
          toast.error("无法读取模型服务商列表", { description: errorMessage(result.error) });
        }
      }
    }).finally(() => {
      if (current) {
        setLoadingTargets((previous) => ({
          ...previous,
          ...Object.fromEntries(targetKeys.map((key) => [key, false])),
        }));
      }
    });

    return () => {
      current = false;
    };
  }, [hosts, hostsLoaded, runtime.modelSettings]);

  useEffect(() => {
    if (adding || selectedId || selectionDismissed || loadingTargets[targetKey]) return;
    const firstConfigured = providers.find(isConfiguredProvider);
    if (firstConfigured) setSelectedId(firstConfigured.id);
  }, [adding, loadingTargets, providers, selectedId, selectionDismissed, targetKey]);

  async function refreshTarget(target: string): Promise<ModelProviderSettings[]> {
    const controls = controlsFor(runtime, target);
    if (!controls) throw new Error("模型设置暂不可用。");
    const generation = (refreshGenerationRef.current[target] ?? 0) + 1;
    refreshGenerationRef.current[target] = generation;
    const nextProviders = await controls.listProviders();
    if (refreshGenerationRef.current[target] === generation) {
      setProvidersByTarget((previous) => ({ ...previous, [target]: nextProviders }));
      setGroupErrors((previous) => ({ ...previous, [target]: "" }));
    }
    return nextProviders;
  }

  function openAdd(target: string): void {
    if (!controlsFor(runtime, target)) return;
    onTargetChange(target);
    setSelectionDismissed(false);
    setAdding(true);
    setSelectedId(null);
    setDraft(emptyProvider());
    setEditorRevision((revision) => revision + 1);
  }

  function openProvider(target: string, providerId: string): void {
    onTargetChange(target);
    setSelectionDismissed(false);
    setAdding(false);
    setSelectedId(providerId);
  }

  async function runForTarget(
    target: string,
    operation: (controls: ModelSettingsControls) => Promise<void>,
    after?: () => void,
  ): Promise<boolean> {
    const controls = controlsFor(runtime, target);
    if (!controls) {
      toast.error("模型设置暂不可用。");
      return false;
    }

    if (busyRef.current) {
      toast.error("模型设置操作进行中", { description: "请稍后再保存。" });
      return false;
    }
    busyRef.current = true;
    setBusy(true);
    let operationSucceeded = false;
    try {
      await operation(controls);
      operationSucceeded = true;
      onModelsChanged();
      await refreshTarget(target);
      after?.();
      toast.success(modelSettingsSavedMessage(target));
      return true;
    } catch (reason) {
      if (operationSucceeded) {
        after?.();
        toast.success(modelSettingsSavedMessage(target), {
          description: `设置已保存，但模型列表刷新失败：${errorMessage(reason)}`,
        });
        return true;
      }
      toast.error(modelSettingsSaveFailedMessage(target), {
        description: errorMessage(reason),
      });
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function runModelForTarget(
    target: string,
    operation: () => Promise<void>,
  ): Promise<boolean> {
    if (!controlsFor(runtime, target)) {
      toast.error("模型设置暂不可用。");
      return false;
    }

    let operationSucceeded = false;
    try {
      await operation();
      operationSucceeded = true;
      onModelsChanged();
      await refreshTarget(target);
      toast.success(modelSettingsSavedMessage(target));
      return true;
    } catch (reason) {
      if (operationSucceeded) {
        toast.success(modelSettingsSavedMessage(target), {
          description: `设置已保存，但模型列表刷新失败：${errorMessage(reason)}`,
        });
        return true;
      }
      toast.error(modelSettingsSaveFailedMessage(target), {
        description: errorMessage(reason),
      });
      return false;
    }
  }

  async function testNetwork(target: string, provider: ModelProviderSettings): Promise<void> {
    const controls = controlsFor(runtime, target);
    if (!controls) return;
    const key = `${target}:${provider.id}:network`;
    const name = providerDisplayName(provider);
    setTestingKeys((previous) => ({ ...previous, [key]: true }));
    const notificationId = toast.loading(`正在检查 ${name} 的网络连接`, {
      description: "只发送不带凭证的 HEAD 请求，不会调用模型。",
    });
    try {
      const result = await controls.testNetwork(provider.id);
      if (!result.reachable) {
        toast.error(`${name} 网络连接失败`, {
          id: notificationId,
          description: [userFacingError(result.error, "无法连接，请检查 Base URL 和网络。"), String(result.elapsedMs) + " ms"].join(" · "),
        });
        return;
      }
      toast.success(`${name} 网络可达`, {
        id: notificationId,
        description: `HTTP ${result.statusCode} · ${result.elapsedMs} ms。此测试不验证凭证或模型调用。`,
      });
    } catch (reason) {
      toast.error(`${name} 网络检查失败`, {
        id: notificationId,
        description: errorMessage(reason),
      });
    } finally {
      setTestingKeys((previous) => ({ ...previous, [key]: false }));
    }
  }

  async function testModel(
    target: string,
    provider: ModelProviderSettings,
    model: ModelProviderModel,
  ): Promise<void> {
    const controls = controlsFor(runtime, target);
    if (!controls) return;
    const key = `${target}:${provider.id}:model:${model.id}`;
    const name = providerDisplayName(provider);
    setTestingKeys((previous) => ({ ...previous, [key]: true }));
    const notificationId = toast.loading(`正在测试 ${name} · ${model.name || model.id}`, {
      description: "将发送一条最小模型请求，可能产生少量调用费用。",
    });
    try {
      const result = await controls.testModel(provider.id, model.id);
      toast.success(`${name} · ${result.modelId} 可用`, {
        id: notificationId,
        description: `模型响应耗时 ${result.elapsedMs} ms`,
      });
    } catch (reason) {
      toast.error(`${name} · ${model.name || model.id} 测试失败`, {
        id: notificationId,
        description: errorMessage(reason),
      });
    } finally {
      setTestingKeys((previous) => ({ ...previous, [key]: false }));
    }
  }

  async function confirmPendingRemoval(): Promise<void> {
    if (!pendingRemoval) return;
    const removal = pendingRemoval;
    const removed = await runForTarget(
      removal.targetKey,
      (controls) => removal.kind === "provider"
        ? controls.removeCustomProvider(removal.provider.id)
        : controls.removeCredential(removal.provider.id),
      () => {
        if (targetKey === removal.targetKey && selectedId === removal.provider.id) {
          setSelectedId(null);
          setAdding(false);
        }
      },
    );
    if (removed) {
      toast.success(removal.kind === "provider"
        ? `${providerDisplayName(removal.provider)}服务商已删除`
        : `${providerDisplayName(removal.provider)}凭证已移除`);
      setPendingRemoval(null);
    }
  }

  function selectProvider(value: string): void {
    setSelectionDismissed(false);
    setEditorRevision((revision) => revision + 1);
    if (value === CUSTOM_PROVIDER_VALUE) {
      setAdding(true);
      setSelectedId(CUSTOM_PROVIDER_VALUE);
      setDraft(emptyProvider());
      return;
    }
    const provider = providers.find((item) => item.id === value);
    if (!provider) {
      setAdding(false);
      setSelectedId(null);
      return;
    }
    setSelectedId(provider.id);
    setAdding(!isConfiguredProvider(provider));
  }

  const remoteHosts = hosts;

  return (
    <section aria-label="模型设置" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <ScrollArea aria-label="模型服务商列表" className="h-full min-h-0 w-52 shrink-0">
        <div className="p-2">
          <ProviderGroup
            title="本机"
            targetKey="local"
            icon={<Monitor aria-hidden="true" className="size-3.5" />}
            providers={providersByTarget.local ?? []}
            loading={Boolean(loadingTargets.local)}
            error={groupErrors.local}
            selectedTargetKey={targetKey}
            selectedId={selectedId}
            disabled={busy || Boolean(loadingTargets.local)}
            testingKeys={testingKeys}
            onAdd={openAdd}
            onSelect={openProvider}
            onTestNetwork={testNetwork}
            onDelete={(target, provider) => setPendingRemoval({
              kind: "provider",
              targetKey: target,
              targetName: "本机",
              provider,
            })}
          />

          {remoteHosts.length > 0 ? (
            <div className="mt-3">
              {remoteHosts.map((host) => {
                const key = hostTargetKey(host.id);
                const ready = isHostReady(host);
                return (
                  <ProviderGroup
                    key={host.id}
                    title={host.label}
                    targetKey={key}
                    icon={<Server aria-hidden="true" className="size-3.5" />}
                    providers={providersByTarget[key] ?? []}
                    loading={Boolean(loadingTargets[key])}
                    error={groupErrors[key]}
                    unavailableMessage={ready ? undefined : hostUnavailableMessage(host)}
                    selectedTargetKey={targetKey}
                    selectedId={selectedId}
                    disabled={busy || !ready || Boolean(loadingTargets[key])}
                    testingKeys={testingKeys}
                    onAdd={openAdd}
                    onSelect={openProvider}
                    onTestNetwork={testNetwork}
                    onDelete={(target, provider) => setPendingRemoval({
                      kind: "provider",
                      targetKey: target,
                      targetName: host.label,
                      provider,
                    })}
                  />
                );
              })}
            </div>
          ) : null}
        </div>
      </ScrollArea>

      <ScrollArea className="h-full min-h-0 min-w-0 flex-1">
        <div className="p-4 pl-2 sm:p-5 sm:pl-2">
        {(adding || selectedId) && loadingTargets[targetKey] ? (
          <div className="flex h-full min-h-48 items-center justify-center text-sm text-muted-foreground">
            正在加载服务商
          </div>
        ) : adding || selectedProvider ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor={`model-provider-select-${targetKey}`} className="text-sm font-medium leading-none">
                服务商
              </label>
              <Combobox
                items={providerSearchItems}
                itemToStringLabel={providerLabel}
                value={selectedId}
                autoHighlight
                onValueChange={(value) => {
                  if (typeof value === "string") selectProvider(value);
                }}
              >
                <ComboboxInput
                  id={`model-provider-select-${targetKey}`}
                  aria-label="搜索或选择服务商"
                  placeholder="搜索服务商"
                  disabled={Boolean(loadingTargets[targetKey]) || busy || !targetAvailable || !adding}
                  className="w-full"
                />
                <ComboboxContent align="start" className="w-[var(--anchor-width)]">
                  <ScrollArea className="h-72 max-h-(--available-height)">
                    <ComboboxList className="max-h-none overflow-visible">
                      <ComboboxEmpty>没有匹配的服务商</ComboboxEmpty>
                      {providers.map((provider) => (
                        <ComboboxItem key={provider.id} value={provider.id}>
                          {providerDisplayName(provider)}
                        </ComboboxItem>
                      ))}
                      <ComboboxItem value={CUSTOM_PROVIDER_VALUE}>
                        自定义服务商
                      </ComboboxItem>
                    </ComboboxList>
                  </ScrollArea>
                </ComboboxContent>
              </Combobox>
            </div>

            {adding && selectedId === CUSTOM_PROVIDER_VALUE ? (
              <CustomProviderEditor
                busy={busy}
                remoteTarget={isRemoteTarget(targetKey)}
                provider={draft}
                apiOptions={apiOptions}
              onFetchModels={(input) => fetchModelsForTarget(runtime, targetKey, input)}
                onSetModelEnabled={(providerId, modelId, enabled) => runModelForTarget(
                  targetKey,
                  async () => {
                    const controls = controlsFor(runtime, targetKey);
                    if (!controls) throw new Error("模型设置暂不可用。");
                    await controls.setModelEnabled(providerId, modelId, enabled);
                  },
                )}
                onTestModel={undefined}
                resetKey={`${targetKey}:custom:${editorRevision}`}
                onCancel={() => {
                  setAdding(false);
                  setSelectedId(null);
                  setSelectionDismissed(true);
                }}
                onSave={(input) => runForTarget(
                  targetKey,
                  (controls) => controls.addCustomProvider(input),
                  () => {
                    setSelectedId(input.id.trim());
                    setAdding(false);
                  },
                )}
              />
            ) : selectedProvider?.custom ? (
              <CustomProviderEditor
                busy={busy}
                remoteTarget={isRemoteTarget(targetKey)}
                provider={toInput(selectedProvider)}
                apiKeySaved={selectedProvider.apiKeySaved}
                apiOptions={apiOptions}
                onFetchModels={(input) => fetchModelsForTarget(runtime, targetKey, input)}
                onSetModelEnabled={(providerId, modelId, enabled) => runModelForTarget(
                  targetKey,
                  async () => {
                    const controls = controlsFor(runtime, targetKey);
                    if (!controls) throw new Error("模型设置暂不可用。");
                    await controls.setModelEnabled(providerId, modelId, enabled);
                  },
                )}
                onTestModel={(model) => void testModel(targetKey, selectedProvider, model)}
                isModelTesting={(modelId) => Boolean(testingKeys[`${targetKey}:${selectedProvider.id}:model:${modelId}`])}
                editing
                resetKey={`${targetKey}:${selectedProvider.id}:${editorRevision}`}
                onRemoveCredential={() => setPendingRemoval({
                  kind: "credential",
                  targetKey,
                  targetName: targetKey === "local" ? "本机" : selectedHost?.label ?? "远程主机",
                  provider: selectedProvider,
                })}
                onCancel={() => {
                  setAdding(false);
                  setSelectedId(null);
                  setSelectionDismissed(true);
                }}
                onSave={(input) => runForTarget(
                  targetKey,
                  (controls) => controls.updateCustomProvider(input),
                )}
              />
            ) : selectedProvider ? (
              <BuiltinProviderEditor
                provider={selectedProvider}
                resetKey={`${targetKey}:${selectedProvider.id}:${editorRevision}`}
                controls={controlsFor(runtime, targetKey)}
                busy={busy}
                remoteTarget={isRemoteTarget(targetKey)}
                onRemove={() => setPendingRemoval({
                  kind: "credential",
                  targetKey,
                  targetName: targetKey === "local" ? "本机" : selectedHost?.label ?? "远程主机",
                  provider: selectedProvider,
                })}
                onRunSettings={(operation) => runForTarget(targetKey, () => operation())}
                onRunModel={(operation) => runModelForTarget(targetKey, operation)}
                onTestModel={(model) => void testModel(targetKey, selectedProvider, model)}
                isModelTesting={(modelId) => Boolean(testingKeys[`${targetKey}:${selectedProvider.id}:model:${modelId}`])}
              />
            ) : adding && selectedId === null ? (
              <div className="flex min-h-32 items-center justify-center text-center text-sm text-muted-foreground">
                选择一个服务商开始配置，或添加自定义服务商。
              </div>
            ) : (
              <div className="flex min-h-32 items-center justify-center text-sm text-muted-foreground">
                该服务商暂不可用。
              </div>
            )}
          </div>
        ) : loadingTargets[targetKey] ? (
          <div className="flex h-full min-h-48 items-center justify-center text-sm text-muted-foreground">
            正在加载服务商…
          </div>
        ) : providers.some(isConfiguredProvider) ? (
          <div className="flex h-full min-h-48 items-center justify-center text-sm text-muted-foreground">
            选择左侧服务商查看或编辑配置。
          </div>
        ) : (
          <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted-foreground">
            该位置还没有已配置的服务商，点击分组右侧“＋”添加。
          </div>
        )}
        </div>
      </ScrollArea>

      <AlertDialog
        open={Boolean(pendingRemoval)}
        onOpenChange={(open) => {
          if (!open && !busy) setPendingRemoval(null);
        }}
      >
        <AlertDialogContent
          size="sm"
          overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
          className="corner-squircle [&_button]:rounded-[var(--radius)] flex max-h-[min(74vh,44rem)] w-[min(440px,calc(100vw_-_2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none"
        >
          <AlertDialogHeader className="grid gap-2 px-5 pt-5 pb-0 text-left place-items-start">
            <AlertDialogTitle className="text-sm font-semibold">
              {pendingRemoval?.kind === "provider" ? "删除服务商？" : "移除服务商凭证？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingRemoval?.kind === "provider"
                ? `将删除“${providerDisplayName(pendingRemoval.provider)}”及其模型配置和已保存凭证。此操作不可撤销。`
                : `将移除“${pendingRemoval ? providerDisplayName(pendingRemoval.provider) : ""}”在“${pendingRemoval?.targetName}”保存的凭证，不会删除服务商和模型配置。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-b-[var(--dialog-radius)] border-0 bg-transparent p-5 pt-4">
            <AlertDialogCancel size="sm" disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void confirmPendingRemoval()}
            >
              {pendingRemoval?.kind === "provider" ? <Trash2 aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
              {pendingRemoval?.kind === "provider" ? "删除服务商" : "移除凭证"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function ProviderGroup({
  title,
  targetKey,
  icon,
  providers,
  loading,
  error,
  unavailableMessage,
  selectedTargetKey,
  selectedId,
  disabled,
  testingKeys,
  onAdd,
  onSelect,
  onTestNetwork,
  onDelete,
}: {
  title: string;
  targetKey: string;
  icon: ReactNode;
  providers: ModelProviderSettings[];
  loading: boolean;
  error?: string;
  unavailableMessage?: string;
  selectedTargetKey: string;
  selectedId: string | null;
  disabled: boolean;
  testingKeys: Record<string, boolean>;
  onAdd: (target: string) => void;
  onSelect: (target: string, providerId: string) => void;
  onTestNetwork: (target: string, provider: ModelProviderSettings) => void;
  onDelete: (target: string, provider: ModelProviderSettings) => void;
}) {
  const visibleProviders = providers.filter(isConfiguredProvider);
  return (
    <section aria-label={title} className="mb-2">
      <header className="flex h-8 items-center justify-between gap-2 px-2">
        <h3 className="flex min-w-0 items-center gap-2 truncate text-xs font-semibold text-muted-foreground" title={title}>
          {icon}
          <span className="truncate">{title}</span>
        </h3>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={`在${title}添加服务商`}
          title="添加服务商"
          disabled={disabled}
          onClick={() => onAdd(targetKey)}
        >
          <Plus aria-hidden="true" />
        </Button>
      </header>

      {loading ? (
        <div role="status" aria-label={`正在加载${title}服务商列表`} className="space-y-1 px-2 py-2">
          <span className="sr-only">正在加载服务商列表</span>
          <Skeleton aria-hidden="true" className="h-8 w-full rounded-lg" />
        </div>
      ) : error ? null : visibleProviders.length > 0 ? (
        <ul className="space-y-0.5">
          {visibleProviders.map((provider) => {
            const selected = selectedTargetKey === targetKey && selectedId === provider.id;
            const networkTestKey = `${targetKey}:${provider.id}:network`;
            return (
              <li
                key={provider.id}
                className={`group flex min-w-0 items-center gap-0.5 rounded-lg ${
                  selected
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                }`}
              >
                <button
                  type="button"
                  aria-current={selected ? "page" : undefined}
                  disabled={disabled}
                  onClick={() => onSelect(targetKey, provider.id)}
                  className="min-w-0 flex-1 truncate rounded-lg px-2.5 py-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={providerDisplayName(provider)}
                >
                  {providerDisplayName(provider)}
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={(
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`${providerDisplayName(provider)} 更多操作`}
                        title="更多操作"
                        disabled={disabled}
                        className={`mr-2 opacity-0 ${disabled ? "" : "transition-none hover:bg-transparent aria-expanded:bg-transparent aria-expanded:text-inherit group-hover:opacity-100 group-focus-within:opacity-100 data-[popup-open]:opacity-100"}`}
                      />
                    )}
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" animated={false} className="min-w-36">
                    <DropdownMenuItem
                      size="sm"
                      disabled={disabled || Boolean(testingKeys[networkTestKey])}
                      onClick={() => onTestNetwork(targetKey, provider)}
                    >
                      <Wifi aria-hidden="true" />
                      {testingKeys[networkTestKey] ? "测试网络中…" : "测试网络"}
                    </DropdownMenuItem>
                    {provider.custom ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          size="sm"
                          variant="destructive"
                          disabled={disabled}
                          onClick={() => onDelete(targetKey, provider)}
                        >
                          <Trash2 aria-hidden="true" />
                          删除服务商
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            );
          })}
        </ul>
      ) : unavailableMessage ? (
        <p className="px-2 py-2 text-[11px] leading-4 text-muted-foreground">{unavailableMessage}</p>
      ) : (
        <p className="px-2 py-2 text-[11px] leading-4 text-muted-foreground">暂无已配置服务商</p>
      )}
    </section>
  );
}

function ModelCatalog({
  models,
  emptyMessage,
  onEnabledChange,
  renderAction,
}: {
  models: readonly ModelProviderSettingsModel[];
  emptyMessage?: string;
  onEnabledChange?: (modelId: string, enabled: boolean) => void;
  renderAction: (model: ModelProviderSettingsModel, index: number) => ReactNode;
}) {
  return (
    <div className="corner-squircle @container mt-2 overflow-hidden rounded-xl border border-border bg-card">
      <div className="hidden grid-cols-[minmax(0,1fr)_4rem_4rem_2rem_2rem] gap-3 border-b border-border bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground @md:grid">
        <span>模型</span>
        <span className="text-right">上下文窗口</span>
        <span className="text-right">最大输出</span>
        <span className="text-center">启用</span>
        <span className="text-right">操作</span>
      </div>
      {models.length === 0 && emptyMessage ? (
        <p className="px-3 py-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <ul className="divide-y divide-border">
          {models.map((model, index) => (
            <li key={model.id} className="grid grid-cols-2 items-center gap-x-4 gap-y-1 px-3 py-2.5 @md:grid-cols-[minmax(0,1fr)_4rem_4rem_2rem_2rem] @md:gap-3">
              <div className="col-span-2 flex min-h-9 min-w-0 items-center @md:col-span-1">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <p className={`min-w-0 flex-1 truncate text-sm font-medium ${model.enabled === false ? "text-muted-foreground" : "text-foreground"}`}>{model.name || model.id}</p>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{model.id}</p>
                </div>
              </div>
              <p className="self-center text-sm font-medium text-foreground @md:text-right @md:font-mono @md:tabular-nums">
                <span className="mr-1 text-xs font-normal text-muted-foreground @md:hidden">上下文</span>
                {formatTokenLimit(model.contextWindow)}
              </p>
              <p className="self-center text-sm font-medium text-foreground @md:text-right @md:font-mono @md:tabular-nums">
                <span className="mr-1 text-xs font-normal text-muted-foreground @md:hidden">最大输出</span>
                {formatTokenLimit(model.maxTokens)}
              </p>
              <div className="flex items-center justify-center gap-2 text-xs @md:gap-0">
                {model.enabled !== undefined ? (
                  <>
                    <span className="text-muted-foreground @md:hidden">启用</span>
                    <Switch
                      size="sm"
                      aria-label={`${model.enabled ? "关闭" : "启用"} ${model.name || model.id}`}
                      checked={model.enabled}
                      disabled={!onEnabledChange}
                      onCheckedChange={(enabled) => onEnabledChange?.(model.id, enabled)}
                    />
                  </>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </div>
              <div className="flex items-center justify-end">
                {renderAction(model, index)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ModelActionsMenu({ name, disabled, onEdit, onTest, showTest, testDisabled, testing, onDelete, deleteDisabled }: {
  name: string;
  disabled?: boolean;
  onEdit?: () => void;
  onTest?: () => void;
  showTest?: boolean;
  testDisabled?: boolean;
  testing?: boolean;
  onDelete?: () => void;
  deleteDisabled?: boolean;
}) {
  const hasTestAction = showTest || Boolean(onTest);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={`${name} 更多操作`}
            title="更多操作"
            disabled={disabled}
          />
        )}
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" animated={false} className="min-w-32">
        {onEdit ? (
          <DropdownMenuItem size="sm" onClick={onEdit}>
            <Pencil aria-hidden="true" />
            编辑
          </DropdownMenuItem>
        ) : null}
        {hasTestAction ? (
          <DropdownMenuItem
            size="sm"
            disabled={disabled || testing || testDisabled}
            title={testDisabled ? "请先保存服务商" : undefined}
            onClick={onTest}
          >
            <Gauge aria-hidden="true" />
            {testing ? "测试中…" : "测试模型"}
          </DropdownMenuItem>
        ) : null}
        {onDelete ? (
          <>
            {onEdit || hasTestAction ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem size="sm" variant="destructive" disabled={disabled || deleteDisabled} onClick={onDelete}>
              <Trash2 aria-hidden="true" />
              删除
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BuiltinProviderEditor({
  provider,
  resetKey,
  controls,
  busy,
  remoteTarget,
  onRemove,
  onRunSettings,
  onRunModel,
  onTestModel,
  isModelTesting,
}: {
  provider: ModelProviderSettings;
  resetKey: string;
  controls: ModelSettingsControls | undefined;
  busy: boolean;
  remoteTarget: boolean;
  onRemove: () => void;
  onRunSettings: (operation: () => Promise<void>) => Promise<boolean>;
  onRunModel: (operation: () => Promise<void>) => Promise<boolean>;
  onTestModel: (model: ModelProviderModel) => void;
  isModelTesting: (modelId: string) => boolean;
}) {
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [changingApiKey, setChangingApiKey] = useState(!provider.apiKeySaved);
  const [showApiKey, setShowApiKey] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useLayoutEffect(() => {
    setBaseUrl(provider.baseUrl ?? "");
    setApiKey("");
    setChangingApiKey(!provider.apiKeySaved);
    setShowApiKey(false);
    setFieldErrors({});
  }, [provider.apiKeySaved, provider.baseUrl, provider.id, resetKey]);

  async function saveSettings(): Promise<void> {
    if (!controls) {
      toast.error(remoteTarget ? "SSH 主机模型设置保存失败" : "模型设置保存失败", {
        description: "模型设置暂不可用。",
      });
      return;
    }
    const validation = builtinProviderSettingsSchema.safeParse({
      baseUrl,
      apiKey: changingApiKey && apiKey.trim() ? apiKey : undefined,
    });
    if (!validation.success) {
      setFieldErrors(zodFieldErrors(validation.error));
      toast.error(remoteTarget ? "SSH 主机模型设置未保存" : "本机模型设置未保存", {
        description: "请检查标红字段后重试。",
      });
      return;
    }
    setFieldErrors({});
    if (await onRunSettings(() => controls.saveProviderSettings(
      provider.id,
      validation.data.baseUrl,
      validation.data.apiKey?.trim() || undefined,
    ))) {
      setApiKey("");
      setShowApiKey(false);
      setChangingApiKey(!provider.apiKeySaved);
    }
  }

  return (
    <div className="space-y-5">
      <div className="space-y-4">
        <div className="space-y-2">
          <label htmlFor={`provider-base-url-${provider.id}`} className="text-sm font-medium leading-none">
            Base URL
          </label>
          <InputGroup>
            <InputGroupInput
              id={`provider-base-url-${provider.id}`}
              type="url"
              value={baseUrl}
              aria-invalid={Boolean(fieldErrors.baseUrl)}
              aria-describedby={fieldErrors.baseUrl ? `provider-base-url-error-${provider.id}` : undefined}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setFieldErrors((current) => ({ ...current, baseUrl: "" }));
              }}
              placeholder="不填写，使用服务商官方默认地址"
            />
          </InputGroup>
          {fieldErrors.baseUrl ? (
            <p id={`provider-base-url-error-${provider.id}`} role="alert" className="text-xs text-destructive">
              {fieldErrors.baseUrl}
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium leading-none">API Key（可选）</p>
          {provider.apiKeySaved && !changingApiKey ? (
            <div className="flex h-8 items-center gap-2 rounded-lg border border-input px-3 text-sm">
              <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-emerald-600" />
              <span>已配置</span>
              <div className="ml-auto flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="transition-none active:not-aria-[haspopup]:translate-y-0!"
                  onClick={() => setChangingApiKey(true)}
                >
                  更换
                </Button>
                <span aria-hidden="true" className="h-4 w-px bg-border" />
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-destructive transition-none hover:text-destructive active:not-aria-[haspopup]:translate-y-0!"
                  onClick={onRemove}
                >
                  移除
                </Button>
              </div>
            </div>
          ) : (
            <InputGroup>
              <InputGroupInput
                type={showApiKey ? "text" : "password"}
                autoComplete="new-password"
                maxLength={4096}
                value={apiKey}
                aria-invalid={Boolean(fieldErrors.apiKey)}
                aria-describedby={fieldErrors.apiKey ? `provider-api-key-error-${provider.id}` : undefined}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setFieldErrors((current) => ({ ...current, apiKey: "" }));
                }}
                placeholder={provider.apiKeySaved ? "输入新 API Key 以替换" : "输入 API Key"}
                className="text-sm"
              />
              <InputGroupAddon align="inline-end">
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="min-w-10 transition-none active:not-aria-[haspopup]:translate-y-0!"
                    aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                    onClick={() => setShowApiKey((visible) => !visible)}
                  >
                    {showApiKey ? "隐藏" : "显示"}
                  </Button>
                  {provider.apiKeySaved ? (
                    <>
                      <span aria-hidden="true" className="h-4 w-px bg-border" />
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="min-w-10 transition-none active:not-aria-[haspopup]:translate-y-0!"
                        onClick={() => {
                          setApiKey("");
                          setShowApiKey(false);
                          setChangingApiKey(false);
                        }}
                      >
                        取消
                      </Button>
                    </>
                  ) : null}
                </div>
              </InputGroupAddon>
            </InputGroup>
          )}
          {fieldErrors.apiKey ? (
            <p id={`provider-api-key-error-${provider.id}`} role="alert" className="text-xs text-destructive">
              {fieldErrors.apiKey}
            </p>
          ) : null}
        </div>
      </div>
      <div className="pt-4">
        <div className="flex items-center justify-between gap-3">
          <h5 className="text-sm font-medium">模型目录</h5>
          <span className="text-xs text-muted-foreground">{provider.models.length} 个模型</span>
        </div>
        <ModelCatalog
          models={provider.models}
          onEnabledChange={controls ? (modelId, enabled) => {
            void onRunModel(() => controls.setModelEnabled(provider.id, modelId, enabled));
          } : undefined}
          renderAction={(model) => (
            <BuiltinModelLimitsEditor
              model={model}
              disabled={!controls || busy}
              remoteTarget={remoteTarget}
              testing={isModelTesting(model.id)}
              onTest={() => onTestModel(model)}
              onSave={(limits) => controls
                ? onRunModel(
                  () => controls.setBuiltinModelLimits(provider.id, model.id, limits),
                )
                : Promise.resolve(false)}
            />
          )}
        />
      </div>
      <div className="flex items-center justify-end gap-2 pt-3">
        <Button
          type="button"
          size="sm"
          className="rounded-[var(--radius)]"
          disabled={!controls || busy}
          onClick={() => void saveSettings()}
        >
          保存更改
        </Button>
      </div>
    </div>
  );
}

function ModelSettingsDialogFrame({
  title,
  children,
  footer,
  size = "regular",
  heightConstrained = false,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "narrow" | "regular";
  heightConstrained?: boolean;
}) {
  const widthClassName = size === "narrow"
    ? "w-[min(440px,calc(100vw_-_2rem))]"
    : "w-[min(520px,calc(100vw_-_2rem))]";

  return (
    <DialogContent
      showCloseButton
      forceOverlay
      overlayClassName="bg-black/10 supports-backdrop-filter:backdrop-blur-none"
      contentMotion="lifecycle"
      className={`corner-squircle [&_button]:rounded-[var(--radius)] flex max-h-[min(74vh,44rem)] ${heightConstrained ? "h-[min(74vh,44rem)]" : ""} ${widthClassName} max-w-none flex-col gap-0 overflow-hidden rounded-[var(--dialog-radius)] bg-popover p-0 text-popover-foreground shadow-2xl ring-0 sm:max-w-none`}
    >
      <DialogHeader className="flex h-12 shrink-0 flex-row items-center justify-between px-5 pr-14">
        <DialogTitle className="text-sm font-semibold">{title}</DialogTitle>
      </DialogHeader>
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="mx-auto w-full max-w-2xl space-y-5 px-5 py-4">
          {children}
        </div>
      </ScrollArea>
      {footer ? <div className="shrink-0 px-5 py-4">{footer}</div> : null}
    </DialogContent>
  );
}

function TokenLimitNumberInput({
  id,
  label,
  value,
  invalid,
  errorId,
  placeholder,
  className = "w-full min-w-0",
  onValueChange,
}: {
  id: string;
  label: string;
  value: string;
  invalid: boolean;
  errorId: string;
  placeholder?: string;
  className?: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <NumberField.Root
      className={className}
      min={1}
      step={1}
      format={{ useGrouping: false, maximumFractionDigits: 0 }}
      value={value === "" ? null : Number(value)}
      onValueChange={(nextValue) => onValueChange(nextValue === null ? "" : String(nextValue))}
    >
      <NumberField.Group render={<ButtonGroup className="h-8 w-full min-w-0 overflow-hidden rounded-lg border border-input bg-transparent focus-within:border-ring has-[[aria-invalid=true]]:border-destructive dark:bg-input/30" />}>
        <NumberField.Decrement
          render={<Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`减少${label}`}
            title={`减少${label}`}
            className="h-full w-8 rounded-r-none! border-0 border-r border-input text-muted-foreground transition-none active:translate-y-0 hover:bg-muted [&_svg]:size-3.5"
          />}
        >
          <Minus aria-hidden="true" className="size-3.5" />
        </NumberField.Decrement>
        <NumberField.Input
          id={id}
          data-slot="input"
          placeholder={placeholder}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          className="h-full min-w-0 flex-1 border-y-0 border-l-0 border-r border-input bg-transparent px-2.5 py-1 text-base outline-none placeholder:text-muted-foreground focus-visible:outline-none md:text-sm"
        />
        <NumberField.Increment
          render={<Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`增加${label}`}
            title={`增加${label}`}
            className="h-full w-8 rounded-l-none! border-0 text-muted-foreground transition-none active:translate-y-0 hover:bg-muted [&_svg]:size-3.5"
          />}
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </NumberField.Increment>
      </NumberField.Group>
    </NumberField.Root>
  );
}

function BuiltinModelLimitsEditor({
  model,
  disabled,
  remoteTarget,
  testing,
  onTest,
  onSave,
}: {
  model: ModelProviderSettingsModel;
  disabled: boolean;
  remoteTarget: boolean;
  testing: boolean;
  onTest: () => void;
  onSave: (limits: { contextWindow?: number | null; maxTokens?: number | null }) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [contextWindow, setContextWindow] = useState(String(model.contextWindow ?? ""));
  const [maxTokens, setMaxTokens] = useState(String(model.maxTokens ?? ""));
  const [resetContextWindow, setResetContextWindow] = useState(false);
  const [resetMaxTokens, setResetMaxTokens] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const savingRef = useRef(false);

  useLayoutEffect(() => {
    if (!open) return;
    setContextWindow(String(model.contextWindow ?? ""));
    setMaxTokens(String(model.maxTokens ?? ""));
    setResetContextWindow(false);
    setResetMaxTokens(false);
    setFieldErrors({});
  }, [model.contextWindow, model.maxTokens, open]);

  async function saveLimits(): Promise<void> {
    if (savingRef.current) return;
    const changedValues = {
      ...(!resetContextWindow && contextWindow !== String(model.contextWindow ?? "") ? { contextWindow } : {}),
      ...(!resetMaxTokens && maxTokens !== String(model.maxTokens ?? "") ? { maxTokens } : {}),
    };
    const validation = builtinModelLimitsSchema.safeParse(changedValues);
    if (!validation.success) {
      setFieldErrors(zodFieldErrors(validation.error));
      toast.error(remoteTarget ? "SSH 主机模型设置未保存" : "本机模型设置未保存", {
        description: "请检查标红字段后重试。",
      });
      return;
    }

    const limits: { contextWindow?: number | null; maxTokens?: number | null } = {};
    if (resetContextWindow) limits.contextWindow = null;
    else if (validation.data.contextWindow !== undefined) limits.contextWindow = validation.data.contextWindow;
    if (resetMaxTokens) limits.maxTokens = null;
    else if (validation.data.maxTokens !== undefined) limits.maxTokens = validation.data.maxTokens;
    if (Object.keys(limits).length === 0) {
      toast.info("模型设置没有变化", { description: "没有需要保存的更改。" });
      setOpen(false);
      return;
    }

    savingRef.current = true;
    try {
      if (await onSave(limits)) setOpen(false);
    } finally {
      savingRef.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ModelActionsMenu
        name={model.name || model.id}
        disabled={disabled}
        testing={testing}
        onTest={onTest}
        onEdit={model.defaultContextWindow !== undefined || model.defaultMaxTokens !== undefined ? () => setOpen(true) : undefined}
      />
      <ModelSettingsDialogFrame
        title="编辑模型参数"
        size="narrow"
        footer={(
          <div className="flex items-center justify-between gap-2">
            {(model.contextWindowOverridden || model.maxTokensOverridden) ? (
              <Button type="button" size="sm" variant="outline" onClick={() => {
                if (model.contextWindowOverridden) {
                  setContextWindow(String(model.defaultContextWindow ?? ""));
                  setResetContextWindow(true);
                }
                if (model.maxTokensOverridden) {
                  setMaxTokens(String(model.defaultMaxTokens ?? ""));
                  setResetMaxTokens(true);
                }
                setFieldErrors({});
              }}>
                <RotateCcw aria-hidden="true" />
                恢复官方值
              </Button>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>取消</Button>
              <Button type="button" size="sm" disabled={disabled} onClick={() => void saveLimits()}>
                保存更改
              </Button>
            </div>
          </div>
        )}
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <label htmlFor={`model-context-window-${model.id}`} className="text-sm font-medium">
              上下文窗口（Token）
            </label>
            <TokenLimitNumberInput
              id={`model-context-window-${model.id}`}
              label="上下文窗口"
              value={contextWindow}
              invalid={Boolean(fieldErrors.contextWindow)}
              errorId={`model-context-window-error-${model.id}`}
              className="w-full"
              onValueChange={(value) => {
                setContextWindow(value);
                setResetContextWindow(false);
                setFieldErrors((current) => ({ ...current, contextWindow: "" }));
              }}
            />
            {fieldErrors.contextWindow ? <p id={`model-context-window-error-${model.id}`} role="alert" className="text-xs text-destructive">{fieldErrors.contextWindow}</p> : null}
          </div>
          <div className="space-y-2">
            <label htmlFor={`model-max-tokens-${model.id}`} className="text-sm font-medium">
              最大输出（Token）
            </label>
            <TokenLimitNumberInput
              id={`model-max-tokens-${model.id}`}
              label="最大输出"
              value={maxTokens}
              invalid={Boolean(fieldErrors.maxTokens)}
              errorId={`model-max-tokens-error-${model.id}`}
              className="w-full"
              onValueChange={(value) => {
                setMaxTokens(value);
                setResetMaxTokens(false);
                setFieldErrors((current) => ({ ...current, maxTokens: "" }));
              }}
            />
            {fieldErrors.maxTokens ? <p id={`model-max-tokens-error-${model.id}`} role="alert" className="text-xs text-destructive">{fieldErrors.maxTokens}</p> : null}
          </div>
        </div>
      </ModelSettingsDialogFrame>
    </Dialog>
  );
}

function CustomProviderEditor({
  busy,
  remoteTarget,
  provider,
  apiKeySaved = false,
  apiOptions,
  onFetchModels,
  onSetModelEnabled,
  onTestModel,
  isModelTesting,
  editing = false,
  resetKey,
  onRemoveCredential,
  onCancel,
  onSave,
}: {
  busy: boolean;
  remoteTarget: boolean;
  provider: ModelProviderInput;
  apiKeySaved?: boolean;
  apiOptions: ModelApiOption[];
  onFetchModels: (input: ModelUpstreamModelsInput) => Promise<ModelUpstreamModelsResult>;
  onSetModelEnabled: (providerId: string, modelId: string, enabled: boolean) => Promise<boolean>;
  onTestModel?: (model: ModelProviderModel) => void;
  isModelTesting?: (modelId: string) => boolean;
  editing?: boolean;
  resetKey: string;
  onRemoveCredential?: () => void;
  onCancel: () => void;
  onSave: (provider: ModelProviderInput) => Promise<boolean>;
}) {
  const [form, setForm] = useState(provider);
  const [changingApiKey, setChangingApiKey] = useState(!apiKeySaved);
  const [showApiKey, setShowApiKey] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [upstreamModels, setUpstreamModels] = useState<ModelProviderModel[] | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelDialog, setModelDialog] = useState<{
    index: number | null;
    model: ModelProviderModel;
  } | null>(null);
  const fetchGeneration = useRef(0);
  const savedModelIds = new Set(provider.models.map((model) => model.id));

  useLayoutEffect(() => {
    fetchGeneration.current += 1;
    setForm(provider);
    setShowApiKey(false);
    setFieldErrors({});
    setUpstreamModels(null);
    setFetchingModels(false);
    setModelDialog(null);
  }, [provider.id, resetKey]);

  useLayoutEffect(() => {
    setChangingApiKey(!apiKeySaved);
    setShowApiKey(false);
    setForm((current) => ({ ...current, apiKey: undefined }));
  }, [apiKeySaved]);

  const update = (values: Partial<ModelProviderInput>) => setForm((current) => ({ ...current, ...values }));
  const clearFieldError = (field: string) => {
    setFieldErrors((current) => ({ ...current, [field]: "" }));
  };
  const availableApis = form.api && !apiOptions.some((api) => api.id === form.api)
    ? [...apiOptions, { id: form.api, label: form.api }]
    : apiOptions;
  const invalidateUpstreamModels = () => {
    fetchGeneration.current += 1;
    setUpstreamModels(null);
    setFetchingModels(false);
  };
  const fetchUpstreamModels = async () => {
    const generation = ++fetchGeneration.current;
    setFetchingModels(true);
    try {
      const result = await onFetchModels({
        baseUrl: form.baseUrl,
        api: form.api,
        apiKey: form.apiKey,
        ...(editing ? { providerId: form.id } : {}),
      });
      if (generation !== fetchGeneration.current) return;
      setUpstreamModels(result.models);
      if (result.models.length > 0) {
        setForm((current) => ({
          ...current,
          models: mergeFetchedModels(current.models, result.models),
        }));
        setFieldErrors((current) => Object.fromEntries(
          Object.entries(current).filter(([field]) => field !== "models" && !/^models\.\d+\.id$/u.test(field)),
        ));
      }
      if (result.baseUrl !== form.baseUrl.trim().replace(/\/+$/u, "")) {
        update({ baseUrl: result.baseUrl });
        clearFieldError("baseUrl");
      }
      if (result.models.length === 0) toast.error("服务商没有返回可用模型。");
    } catch (reason) {
      if (generation === fetchGeneration.current) {
        toast.error("同步模型失败", { description: errorMessage(reason) });
      }
    } finally {
      if (generation === fetchGeneration.current) setFetchingModels(false);
    }
  };
  const upstreamModelsListId = `provider-model-options-${resetKey}`;
  const saveModel = (model: ModelProviderModel) => {
    if (!modelDialog) return;
    setForm((current) => ({
      ...current,
      models: modelDialog.index === null
        ? [...current.models, model]
        : current.models.map((currentModel, index) => index === modelDialog.index ? model : currentModel),
    }));
    setModelDialog(null);
    clearFieldError("models");
  };
  const setModelEnabled = async (modelId: string, enabled: boolean): Promise<void> => {
    const updateDraft = () => setForm((current) => ({
      ...current,
      models: current.models.map((model) => model.id === modelId ? { ...model, enabled } : model),
    }));
    const savedModel = provider.models.some((model) => model.id === modelId);
    if (!editing || !savedModel) {
      updateDraft();
      return;
    }
    if (await onSetModelEnabled(form.id, modelId, enabled)) updateDraft();
  };

  return (
    <div className="space-y-5">
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-2">
            <span className="text-sm font-medium leading-none">服务商 ID</span>
            <InputGroup>
              <InputGroupInput
                disabled={editing}
                value={form.id}
                aria-invalid={Boolean(fieldErrors.id)}
                onChange={(event) => {
                  update({ id: event.target.value, name: event.target.value });
                  clearFieldError("id");
                }}
                placeholder="例如：my-provider"
              />
            </InputGroup>
            {fieldErrors.id ? <p role="alert" className="text-xs text-destructive">{fieldErrors.id}</p> : null}
          </label>
          <label className="space-y-2">
            <span className="text-sm font-medium leading-none">API 格式</span>
            <Select value={form.api} onValueChange={(api) => {
              if (!api) return;
              invalidateUpstreamModels();
              update({ api });
              clearFieldError("api");
            }}>
              <SelectTrigger aria-label="API 格式" className="w-full">
                <SelectValue placeholder="选择 API 格式" />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {availableApis.map((api) => (
                  <SelectItem key={api.id} value={api.id} className="px-2.5">{api.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErrors.api ? <p role="alert" className="text-xs text-destructive">{fieldErrors.api}</p> : null}
          </label>
        </div>
        <label className="block space-y-2">
          <span className="text-sm font-medium leading-none">Base URL</span>
          <InputGroup>
            <InputGroupInput
              value={form.baseUrl}
              aria-invalid={Boolean(fieldErrors.baseUrl)}
              onChange={(event) => {
                invalidateUpstreamModels();
                update({ baseUrl: event.target.value });
                clearFieldError("baseUrl");
              }}
              placeholder="https://api.example.com/v1"
            />
          </InputGroup>
          {fieldErrors.baseUrl ? <p role="alert" className="text-xs text-destructive">{fieldErrors.baseUrl}</p> : null}
        </label>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium leading-none">API Key（可选）</p>
        {apiKeySaved && !changingApiKey ? (
          <div className="flex h-8 items-center gap-2 rounded-lg border border-input px-3 text-sm">
            <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-emerald-600" />
            <span>已配置</span>
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="transition-none active:not-aria-[haspopup]:translate-y-0!"
                onClick={() => setChangingApiKey(true)}
              >
                更换
              </Button>
              <span aria-hidden="true" className="h-4 w-px bg-border" />
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-destructive transition-none hover:text-destructive active:not-aria-[haspopup]:translate-y-0!"
                disabled={!onRemoveCredential}
                onClick={() => onRemoveCredential?.()}
              >
                移除
              </Button>
            </div>
          </div>
        ) : (
          <InputGroup>
            <InputGroupInput
              type={showApiKey ? "text" : "password"}
              autoComplete="new-password"
              maxLength={4096}
              value={form.apiKey ?? ""}
              aria-invalid={Boolean(fieldErrors.apiKey)}
              aria-describedby={fieldErrors.apiKey ? `custom-provider-api-key-error-${resetKey}` : undefined}
              onChange={(event) => {
                invalidateUpstreamModels();
                update({ apiKey: event.target.value });
                clearFieldError("apiKey");
              }}
              placeholder={apiKeySaved ? "输入新 API Key 以替换" : "输入 API Key"}
              className="text-sm"
            />
            <InputGroupAddon align="inline-end">
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="min-w-10 transition-none active:not-aria-[haspopup]:translate-y-0!"
                  aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                  onClick={() => setShowApiKey((visible) => !visible)}
                >
                  {showApiKey ? "隐藏" : "显示"}
                </Button>
                {apiKeySaved ? (
                  <>
                    <span aria-hidden="true" className="h-4 w-px bg-border" />
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="min-w-10 transition-none active:not-aria-[haspopup]:translate-y-0!"
                      onClick={() => {
                        update({ apiKey: undefined });
                        setShowApiKey(false);
                        setChangingApiKey(false);
                      }}
                    >
                      取消
                    </Button>
                  </>
                ) : null}
              </div>
            </InputGroupAddon>
          </InputGroup>
        )}
        {fieldErrors.apiKey ? <p role="alert" className="text-xs text-destructive">{fieldErrors.apiKey}</p> : null}
      </div>
      <div className="pt-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h5 className="text-sm font-medium">模型目录</h5>
            <span className="text-xs text-muted-foreground">{form.models.length} 个模型</span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              className="rounded-[var(--radius)] border-0"
              aria-label={fetchingModels ? "同步中" : "同步模型"}
              title={fetchingModels ? "同步中" : "同步模型"}
              disabled={busy || fetchingModels || !form.baseUrl.trim()}
              onClick={() => void fetchUpstreamModels()}
            >
              <RefreshCw aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              className="rounded-[var(--radius)] border-0"
              aria-label="添加模型"
              title="添加模型"
              onClick={() => setModelDialog({ index: null, model: { ...EMPTY_MODEL } })}
            >
              <Plus aria-hidden="true" />
            </Button>
          </div>
        </div>
        {upstreamModels && upstreamModels.length > 0 ? (
          <p className="mb-2 text-xs text-muted-foreground">已导入 {upstreamModels.length} 个模型，可继续调整模型配置。</p>
        ) : null}
        {upstreamModels && upstreamModels.length > 0 ? (
          <datalist id={upstreamModelsListId}>
            {upstreamModels.map((model) => <option key={model.id} value={model.id} label={model.name || model.id} />)}
          </datalist>
        ) : null}
        {fieldErrors.models ? <p role="alert" className="mb-2 text-xs text-destructive">{fieldErrors.models}</p> : null}
        <ModelCatalog
          models={form.models}
          emptyMessage="暂无模型"
          onEnabledChange={!busy ? (modelId, enabled) => {
            void setModelEnabled(modelId, enabled);
          } : undefined}
          renderAction={(model, index) => (
            <ModelActionsMenu
              name={model.name || model.id}
              disabled={busy}
              testing={isModelTesting?.(model.id) ?? false}
              onEdit={() => setModelDialog({ index, model: { ...model } })}
              showTest={editing}
              testDisabled={editing && !savedModelIds.has(model.id)}
              onTest={editing && savedModelIds.has(model.id) && onTestModel
                ? () => onTestModel(model)
                : undefined}
              deleteDisabled={form.models.length <= 1}
              onDelete={() => {
                setForm((current) => ({
                  ...current,
                  models: current.models.filter((currentModel) => currentModel.id !== model.id),
                }));
                clearFieldError("models");
              }}
            />
          )}
        />
      </div>
      <div className="flex items-center justify-end gap-2 pt-3">
        <Button type="button" size="sm" variant="outline" className="rounded-[var(--radius)]" onClick={onCancel}>取消</Button>
        <Button
          type="button"
          size="sm"
          className="rounded-[var(--radius)]"
          disabled={busy || fetchingModels}
          onClick={async () => {
            const validation = customProviderSchema.safeParse(form);
            if (!validation.success) {
              setFieldErrors(zodFieldErrors(validation.error));
              toast.error(remoteTarget ? "SSH 主机模型设置未保存" : "本机模型设置未保存", {
                description: "请检查标红字段后重试。",
              });
              return;
            }
            setFieldErrors({});
            const providerToSave = {
              ...validation.data,
              name: validation.data.id,
              models: validation.data.models.filter((model) => model.id),
            };
            if (await onSave(providerToSave)) {
              setForm((current) => ({ ...current, models: providerToSave.models, apiKey: undefined }));
              setShowApiKey(false);
              setChangingApiKey(!apiKeySaved);
            }
          }}
        >
          {editing ? "保存更改" : "添加服务商"}
        </Button>
      </div>
      <CustomModelDialog
        open={Boolean(modelDialog)}
        editing={modelDialog ? modelDialog.index !== null : false}
        model={modelDialog?.model ?? EMPTY_MODEL}
        upstreamModels={upstreamModels}
        upstreamModelsListId={upstreamModelsListId}
        onOpenChange={(open) => {
          if (!open) setModelDialog(null);
        }}
        onSave={saveModel}
      />
    </div>
  );
}

function CustomModelDialog({
  open,
  editing,
  model,
  upstreamModels,
  upstreamModelsListId,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  editing: boolean;
  model: ModelProviderModel;
  upstreamModels: ModelProviderModel[] | null;
  upstreamModelsListId: string;
  onOpenChange: (open: boolean) => void;
  onSave: (model: ModelProviderModel) => void;
}) {
  const [draft, setDraft] = useState<ModelProviderModel>(model);
  const [thinkingLevelValues, setThinkingLevelValues] = useState<
    Record<AgentThinkingLevel, ThinkingLevelDraftValue>
  >(() => thinkingLevelDraft(model));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useLayoutEffect(() => {
    if (!open) return;
    setDraft({ ...model });
    setThinkingLevelValues(thinkingLevelDraft(model));
    setFieldErrors({});
  }, [model, open]);

  function save(): void {
    const validation = customModelSchema.safeParse(draft);
    if (!validation.success) {
      setFieldErrors(zodFieldErrors(validation.error));
      toast.error("自定义模型设置未通过校验", { description: "请检查标红字段后重试。" });
      return;
    }
    const modelToSave = { ...validation.data };
    delete modelToSave.supportedThinkingLevels;
    onSave({
      ...modelToSave,
      thinkingLevelMap: draft.reasoning
        ? thinkingLevelMapForValues(thinkingLevelValues)
        : undefined,
    });
    toast.success("自定义模型草稿已更新", {
      description: "点击服务商的“保存更改”后才会写入配置。",
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ModelSettingsDialogFrame
        title={editing ? "编辑模型" : "添加模型"}
        size="narrow"
        heightConstrained
        footer={(
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="button" size="sm" onClick={save}>{editing ? "更新草稿" : "添加到草稿"}</Button>
          </div>
        )}
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <label htmlFor="custom-model-id" className="text-sm font-medium leading-none">模型 ID</label>
            <InputGroup aria-invalid={Boolean(fieldErrors.id)}>
              <InputGroupInput
                id="custom-model-id"
                list={upstreamModels?.length ? upstreamModelsListId : undefined}
                value={draft.id}
                aria-invalid={Boolean(fieldErrors.id)}
                onChange={(event) => {
                  const selectedModel = upstreamModels?.find((candidate) => candidate.id === event.target.value);
                  setDraft((current) => selectedModel
                    ? { ...current, ...selectedModel }
                    : {
                        ...current,
                        id: event.target.value,
                        thinkingLevelMap: undefined,
                        supportedThinkingLevels: undefined,
                      });
                  setThinkingLevelValues(thinkingLevelDraft(selectedModel ?? {
                    id: event.target.value,
                    name: "",
                    reasoning: true,
                  }));
                  setFieldErrors((current) => ({ ...current, id: "" }));
                }}
                placeholder="例如：gpt-4.1"
              />
            </InputGroup>
            {fieldErrors.id ? <p role="alert" className="text-xs text-destructive">{fieldErrors.id}</p> : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="custom-model-name" className="text-sm font-medium leading-none">显示名称</label>
            <InputGroup>
              <InputGroupInput
                id="custom-model-name"
                value={draft.name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                placeholder="可选，默认使用模型 ID"
              />
            </InputGroup>
          </div>
          <div className="space-y-3">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label htmlFor="custom-model-context-window" className="text-sm font-medium leading-none">上下文窗口</label>
                <TokenLimitNumberInput
                  id="custom-model-context-window"
                  label="上下文窗口"
                  value={draft.contextWindow === undefined ? "" : String(draft.contextWindow)}
                  invalid={Boolean(fieldErrors.contextWindow)}
                  errorId="custom-model-context-window-error"
                  placeholder="可选"
                  onValueChange={(value) => {
                    setDraft((current) => ({ ...current, contextWindow: value ? Number(value) : undefined }));
                    setFieldErrors((current) => ({ ...current, contextWindow: "" }));
                  }}
                />
                {fieldErrors.contextWindow ? <p id="custom-model-context-window-error" role="alert" className="text-xs text-destructive">{fieldErrors.contextWindow}</p> : null}
              </div>
              <div className="space-y-2">
                <label htmlFor="custom-model-max-tokens" className="text-sm font-medium leading-none">最大输出</label>
                <TokenLimitNumberInput
                  id="custom-model-max-tokens"
                  label="最大输出"
                  value={draft.maxTokens === undefined ? "" : String(draft.maxTokens)}
                  invalid={Boolean(fieldErrors.maxTokens)}
                  errorId="custom-model-max-tokens-error"
                  placeholder="可选"
                  onValueChange={(value) => {
                    setDraft((current) => ({ ...current, maxTokens: value ? Number(value) : undefined }));
                    setFieldErrors((current) => ({ ...current, maxTokens: "" }));
                  }}
                />
                {fieldErrors.maxTokens ? <p id="custom-model-max-tokens-error" role="alert" className="text-xs text-destructive">{fieldErrors.maxTokens}</p> : null}
              </div>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">输入类型</legend>
              <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
                <label className="flex items-center gap-1.5">
                  <Checkbox
                    checked={draft.reasoning ?? false}
                    onCheckedChange={(checked) => {
                      const reasoning = checked === true;
                      setDraft((current) => ({ ...current, reasoning }));
                      if (reasoning && !draft.thinkingLevelMap) {
                        setThinkingLevelValues(thinkingLevelDraft({
                          ...draft,
                          supportedThinkingLevels: model.supportedThinkingLevels,
                        }));
                      }
                    }}
                  />
                  支持推理
                </label>
                <label className="flex items-center gap-1.5">
                  <Checkbox checked={draft.imageInput ?? false} onCheckedChange={(checked) => setDraft((current) => ({ ...current, imageInput: checked === true }))} />
                  支持图片
                </label>
              </div>
            </fieldset>
          </div>
          {draft.reasoning ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">思考档位</legend>
              <div className="space-y-2">
                {thinkingLevels.map((level) => (
                  <div key={level} className="grid grid-cols-[4rem_minmax(0,1fr)_5rem] items-center gap-3">
                    <label htmlFor={`thinking-level-${level}`} className="text-sm text-muted-foreground">
                      {agentThinkingLevelLabel(level)}
                    </label>
                    <InputGroup>
                      <InputGroupInput
                        id={`thinking-level-${level}`}
                        value={thinkingLevelValues[level].value}
                        disabled={!thinkingLevelValues[level].enabled}
                        onChange={(event) => {
                          const value = event.target.value;
                          setThinkingLevelValues((current) => ({
                            ...current,
                            [level]: { ...current[level], value },
                          }));
                        }}
                        placeholder="输入上游映射值"
                        aria-label={`${agentThinkingLevelLabel(level)}上游映射值`}
                      />
                    </InputGroup>
                    <Button
                      type="button"
                      size="xs"
                      variant={thinkingLevelValues[level].enabled ? "secondary" : "outline"}
                      aria-pressed={thinkingLevelValues[level].enabled}
                      aria-label={`${thinkingLevelValues[level].enabled ? "禁用" : "启用"}${agentThinkingLevelLabel(level)}思考强度`}
                      onClick={() => {
                        setThinkingLevelValues((current) => ({
                          ...current,
                          [level]: {
                            ...current[level],
                            enabled: !current[level].enabled,
                          },
                        }));
                      }}
                    >
                      {thinkingLevelValues[level].enabled ? "禁用" : "启用"}
                    </Button>
                  </div>
                ))}
              </div>
            </fieldset>
          ) : null}
        </div>
      </ModelSettingsDialogFrame>
    </Dialog>
  );
}

function emptyProvider(): ModelProviderInput {
  return {
    id: "",
    name: "",
    baseUrl: "",
    api: "openai-completions",
    models: [],
  };
}

function toInput(provider: ModelProviderSettings): ModelProviderInput {
  return {
    id: provider.id,
    name: provider.custom ? provider.id : provider.name,
    baseUrl: provider.baseUrl ?? "",
    api: provider.api ?? "openai-completions",
    models: provider.models.map((model) => ({ ...model })),
  };
}

interface ThinkingLevelDraftValue {
  enabled: boolean;
  value: string;
}

function defaultThinkingLevelValue(level: AgentThinkingLevel): string {
  return level === "off" ? "none" : level;
}

function thinkingLevelDraft(
  model: ModelProviderModel,
): Record<AgentThinkingLevel, ThinkingLevelDraftValue> {
  return Object.fromEntries(
    thinkingLevels.map((level) => {
      const hasMapping = model.thinkingLevelMap && Object.hasOwn(model.thinkingLevelMap, level);
      const mapping = hasMapping ? model.thinkingLevelMap?.[level] : undefined;
      const enabled = hasMapping
        ? mapping !== null
        : model.supportedThinkingLevels
          ? model.supportedThinkingLevels.includes(level)
          : level !== "xhigh" && level !== "max";
      return [level, {
        enabled,
        value: typeof mapping === "string" ? mapping : defaultThinkingLevelValue(level),
      }];
    }),
  ) as Record<AgentThinkingLevel, ThinkingLevelDraftValue>;
}

function thinkingLevelMapForValues(
  values: Record<AgentThinkingLevel, ThinkingLevelDraftValue>,
): NonNullable<ModelProviderModel["thinkingLevelMap"]> {
  const map: NonNullable<ModelProviderModel["thinkingLevelMap"]> = {};
  for (const level of thinkingLevels) {
    const { enabled, value } = values[level];
    map[level] = enabled
      ? value.trim() || defaultThinkingLevelValue(level)
      : null;
  }
  return map;
}

function hostUnavailableMessage(host: RemoteHostSummary): string {
  if (host.status !== "connected") return "主机未连接";
  if (host.runtimeStatus !== "ready") return "运行环境未就绪";
  return "";
}

function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.join(".");
    if (path && !fieldErrors[path]) fieldErrors[path] = issue.message;
  }
  return fieldErrors;
}

function errorMessage(error: unknown): string {
  return userFacingError(error, "操作失败，请检查模型设置后重试。");
}

function formatTokenLimit(value: number | undefined): string {
  if (value === undefined) return "—";
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}k`;
  return new Intl.NumberFormat("zh-CN").format(value);
}
