import type {
  AgentMcpConfigView,
  AgentNarrationMode,
  AgentSkillsList,
  AgentToolSettings,
} from "@omnibuddy/contracts";
import type {
  DefaultResourceLoader,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

export function globalSkillsDirectory(resourcesDir: string): string;
export function builtinSkillsDirectory(): string;
export function piUserSkillsDirectory(): string;
export function globalSkillDirectories(resourcesDir: string): string[];
export function setGlobalSkillEnabled(resourcesDir: string, skillId: string, enabled: boolean, options?: { cwd?: string; builtinSkillsDir?: string }): void;
export function globalMcpConfigPath(resourcesDir: string): string;
export function projectSkillsDirectory(cwd: string): string;
export function projectMcpConfigPath(cwd: string): string;
export function listGlobalSkills(resourcesDir: string, options?: { cwd?: string; builtinSkillsDir?: string }): AgentSkillsList;
export function readGlobalMcpConfig(resourcesDir: string): AgentMcpConfigView;
export function readToolSettings(resourcesDir: string): AgentToolSettings;
export function setAgentPreamble(resourcesDir: string, preamble: string): void;
export function setNarrationMode(resourcesDir: string, mode: AgentNarrationMode): void;
export function setCodemodeEnabled(resourcesDir: string, enabled: boolean): void;
export function setPluginEnabled(resourcesDir: string, pluginId: string, enabled: boolean): void;
export function saveGlobalMcpConfig(resourcesDir: string, text: string): void;
export function createOmniResourceLoader(options: {
  cwd: string;
  agentDir: string;
  resourcesDir: string;
  builtinSkillsDir?: string;
  onManualCompactionPrepared?: () => void;
  openUrl?: (url: string) => void | Promise<void>;
}): Promise<{
  resourceLoader: DefaultResourceLoader;
  settingsManager: SettingsManager;
  tools?: string[];
  excludeTools?: string[];
}>;
export function loadOmniMcpConfig(options: {
  resourcesDir: string;
  cwd: string;
  projectTrusted: boolean;
  codemodeEnabled?: boolean;
}): unknown;
