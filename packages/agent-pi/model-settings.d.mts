import type {
  BuiltinModelLimitsPatch,
  ModelApiOption,
  ModelProviderInput,
  ModelProviderSettings,
  ModelUpstreamModelsInput,
  ModelUpstreamModelsResult,
} from "@omnibuddy/contracts";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export class PiModelSettings {
  constructor(agentDir: string, onChange?: () => Promise<void> | void);
  listProviders(): Promise<ModelProviderSettings[]>;
  listApis(): Promise<ModelApiOption[]>;
  listUpstreamModels(input: ModelUpstreamModelsInput): Promise<ModelUpstreamModelsResult>;
  setBuiltinModelLimits(providerId: string, modelId: string, limits: BuiltinModelLimitsPatch): Promise<void>;
  setModelEnabled(providerId: string, modelId: string, enabled: boolean): Promise<void>;
  testNetwork(providerId: string): Promise<{
    reachable: boolean;
    elapsedMs: number;
    statusCode?: number;
    error?: string;
  }>;
  testModel(providerId: string, modelId: string): Promise<{
    modelId: string;
    elapsedMs: number;
  }>;
  removeCredential(providerId: string): Promise<void>;
  saveProviderSettings(providerId: string, baseUrl: string, apiKey?: string): Promise<void>;
  addCustomProvider(input: ModelProviderInput): Promise<void>;
  updateCustomProvider(input: ModelProviderInput): Promise<void>;
  removeCustomProvider(providerId: string): Promise<void>;
}

export function createAgentModelRuntime(
  agentDir: string,
  options?: { includeDisabled?: boolean },
): Promise<ModelRuntime>;
