import { BrowserWindow, ipcMain } from "electron";
import type {
  AgentMcpConfigView,
  AgentResourceSettingsControls,
  AgentSkillsList,
  ModelSettingsTarget,
} from "@omnibuddy/contracts";
import {
  isAgentNarrationMode,
  listGlobalSkills,
  readGlobalMcpConfig,
  readToolSettings,
  saveGlobalMcpConfig,
  setAgentPreamble,
  setCodemodeEnabled,
  setGlobalSkillEnabled,
  setNarrationMode,
  setPluginEnabled,
} from "@omnibuddy/agent-pi";
import { ProjectDirectories } from "./project-directories.js";
import {
  RESOURCE_SETTINGS_LIST_SKILLS_CHANNEL,
  RESOURCE_SETTINGS_READ_TOOLS_CHANNEL,
  RESOURCE_SETTINGS_SET_AGENT_PREAMBLE_CHANNEL,
  RESOURCE_SETTINGS_SET_CODEMODE_ENABLED_CHANNEL,
  RESOURCE_SETTINGS_SET_NARRATION_MODE_CHANNEL,
  RESOURCE_SETTINGS_SET_PLUGIN_ENABLED_CHANNEL,
  RESOURCE_SETTINGS_SET_SKILL_ENABLED_CHANNEL,
  RESOURCE_SETTINGS_READ_MCP_CONFIG_CHANNEL,
  RESOURCE_SETTINGS_RELOAD_CHANNEL,
  RESOURCE_SETTINGS_SAVE_MCP_CONFIG_CHANNEL,
} from "../shared/ipc.js";
import { RemoteHostManager } from "./remote-host-manager.js";

function assertOwningWindow(event: Electron.IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Resource settings requests require the owning window's main frame");
  }
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空。`);
  return value;
}

function targetOf(value: unknown): ModelSettingsTarget {
  if (!value || typeof value !== "object") throw new Error("资源配置目标无效。");
  const target = value as Record<string, unknown>;
  if (target.kind === "local") return { kind: "local" };
  if (target.kind === "remote") {
    return { kind: "remote", hostId: requiredString(target.hostId, "远程主机 ID") };
  }
  throw new Error("资源配置目标无效。");
}

export function registerResourceSettingsHandlers(
  resourcesDir: string,
  builtinSkillsDir: string,
  projectFilePath: string,
  remoteHosts: RemoteHostManager,
  invalidateLocalResources: () => void | Promise<void>,
): void {
  const projects = new ProjectDirectories(projectFilePath);
  const projectCwdFor = async (projectId: string | undefined, target: ModelSettingsTarget): Promise<string | undefined> => {
    if (!projectId) return undefined;
    const project = (await projects.list()).find((candidate) => candidate.id === projectId);
    if (!project) throw new Error("项目不存在。");
    if (target.kind === "local" && !project.hostId) return project.path;
    if (target.kind === "remote" && project.hostId === target.hostId) return project.path;
    throw new Error("当前资源目标与所选项目不匹配。");
  };
  const controlsFor = (target: ModelSettingsTarget): AgentResourceSettingsControls => {
    const remote = target.kind === "remote" ? remoteHosts.resourceSettings(target.hostId) : undefined;
    return {
      readToolSettings: remote?.readToolSettings ?? (async () => readToolSettings(resourcesDir)),
      setAgentPreamble: remote?.setAgentPreamble ?? (async (preamble) => {
        setAgentPreamble(resourcesDir, preamble);
        await invalidateLocalResources();
      }),
      setNarrationMode: remote?.setNarrationMode ?? (async (mode) => setNarrationMode(resourcesDir, mode)),
      setCodemodeEnabled: remote?.setCodemodeEnabled ?? (async (enabled) => {
        setCodemodeEnabled(resourcesDir, enabled);
        await invalidateLocalResources();
      }),
      setPluginEnabled: remote?.setPluginEnabled ?? (async (pluginId, enabled) => {
        setPluginEnabled(resourcesDir, pluginId, enabled);
        await invalidateLocalResources();
      }),
      listSkills: async (projectId): Promise<AgentSkillsList> => {
        const cwd = await projectCwdFor(projectId, target);
        return remote
          ? remote.listSkills(cwd)
          : listGlobalSkills(resourcesDir, { cwd, builtinSkillsDir });
      },
      setSkillEnabled: async (skillId, enabled, projectId) => {
        const cwd = await projectCwdFor(projectId, target);
        if (remote) await remote.setSkillEnabled(skillId, enabled, cwd);
        else setGlobalSkillEnabled(resourcesDir, skillId, enabled, { cwd, builtinSkillsDir });
        if (!remote) await invalidateLocalResources();
      },
      readMcpConfig: async (): Promise<AgentMcpConfigView> => {
        return remote ? remote.readMcpConfig() : readGlobalMcpConfig(resourcesDir);
      },
      saveMcpConfig: remote?.saveMcpConfig ?? (async (text) => {
        saveGlobalMcpConfig(resourcesDir, text);
        await invalidateLocalResources();
      }),
      reloadResources: remote?.reloadResources ?? (async () => { await invalidateLocalResources(); }),
    };
  };
  const withControls = (event: Electron.IpcMainInvokeEvent, target: unknown) => {
    assertOwningWindow(event);
    return controlsFor(targetOf(target));
  };

  ipcMain.handle(RESOURCE_SETTINGS_READ_TOOLS_CHANNEL, (event, target: unknown) =>
    withControls(event, target).readToolSettings());
  ipcMain.handle(RESOURCE_SETTINGS_SET_AGENT_PREAMBLE_CHANNEL, (event, target: unknown, preamble: unknown) =>
    withControls(event, target).setAgentPreamble(requiredString(preamble, "Agent 身份")));
  ipcMain.handle(RESOURCE_SETTINGS_SET_NARRATION_MODE_CHANNEL, (event, target: unknown, mode: unknown) => {
    if (!isAgentNarrationMode(mode)) throw new Error("过程表述模式无效。");
    return withControls(event, target).setNarrationMode(mode);
  });
  ipcMain.handle(RESOURCE_SETTINGS_SET_CODEMODE_ENABLED_CHANNEL, (event, target: unknown, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new Error("Code Mode 启用设置无效。");
    return withControls(event, target).setCodemodeEnabled(enabled);
  });
  ipcMain.handle(RESOURCE_SETTINGS_SET_PLUGIN_ENABLED_CHANNEL, (event, target: unknown, pluginId: unknown, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new Error("插件启用设置无效。");
    return withControls(event, target).setPluginEnabled(requiredString(pluginId, "插件标识"), enabled);
  });
  ipcMain.handle(RESOURCE_SETTINGS_LIST_SKILLS_CHANNEL, (event, target: unknown, projectId: unknown) => {
    const validatedProjectId = projectId === undefined ? undefined : requiredString(projectId, "项目 ID");
    return withControls(event, target).listSkills(validatedProjectId);
  });
  ipcMain.handle(RESOURCE_SETTINGS_SET_SKILL_ENABLED_CHANNEL, (event, target: unknown, skillId: unknown, enabled: unknown, projectId: unknown) => {
    if (typeof skillId !== "string" || !skillId.trim() || skillId.length > 4096 || typeof enabled !== "boolean") {
      throw new Error("Skill 启用设置无效。");
    }
    const validatedProjectId = projectId === undefined ? undefined : requiredString(projectId, "项目 ID");
    return withControls(event, target).setSkillEnabled(skillId, enabled, validatedProjectId);
  });
  ipcMain.handle(RESOURCE_SETTINGS_READ_MCP_CONFIG_CHANNEL, (event, target: unknown) =>
    withControls(event, target).readMcpConfig());
  ipcMain.handle(RESOURCE_SETTINGS_SAVE_MCP_CONFIG_CHANNEL, (event, target: unknown, text: unknown) => {
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 1024 * 1024) {
      throw new Error("MCP 配置必须是 1 MB 以内的文本。");
    }
    return withControls(event, target).saveMcpConfig(text);
  });
  ipcMain.handle(RESOURCE_SETTINGS_RELOAD_CHANNEL, (event, target: unknown) =>
    withControls(event, target).reloadResources());
}
