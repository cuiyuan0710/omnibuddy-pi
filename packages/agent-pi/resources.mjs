import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  loadSkills,
  ProjectTrustStore,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createNarrationExtension, isAgentNarrationMode } from "./src/narration.ts";

const PROJECT_RESOURCE_DIRECTORY = ".omnibuddy";
const RESOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const BUILTIN_SKILLS_DIRECTORY = join(RESOURCE_DIRECTORY, "builtin-skills");
const PLUGIN_DIRECTORY = join(RESOURCE_DIRECTORY, "plugins");
const PLUGIN_IDS = readdirSync(PLUGIN_DIRECTORY, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const DEFAULT_AGENT_PREAMBLE = "你是 OmniBuddy，一名智能工作助手，用户通过图形化聊天页面与你交互。你可以帮助用户处理日常事务、整理信息、分析数据和开发软件。";

export function builtinSkillsDirectory() {
  return BUILTIN_SKILLS_DIRECTORY;
}

export function globalSkillsDirectory(resourcesDir) {
  return join(resourcesDir, "skills");
}

export function piUserSkillsDirectory() {
  return join(homedir(), ".agents", "skills");
}

export function globalSkillDirectories(resourcesDir) {
  return [globalSkillsDirectory(resourcesDir), piUserSkillsDirectory()];
}

export function globalMcpConfigPath(resourcesDir) {
  return join(resourcesDir, "mcp.json");
}

export function projectSkillsDirectory(cwd) {
  return join(cwd, PROJECT_RESOURCE_DIRECTORY, "skills");
}

export function projectMcpConfigPath(cwd) {
  return join(cwd, PROJECT_RESOURCE_DIRECTORY, "mcp.json");
}

function readToolSettingsFile(resourcesDir) {
  const path = join(resourcesDir, "tools-settings.json");
  try {
    const settings = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(settings) || (settings.preamble !== undefined && typeof settings.preamble !== "string")
      || (settings.plugins !== undefined && !isRecord(settings.plugins))
      || (settings.codemode !== undefined && !isRecord(settings.codemode))
      || (settings.codemode?.enabled !== undefined && typeof settings.codemode.enabled !== "boolean")) {
      throw new Error("工具设置格式无效。");
    }
    return settings;
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw new Error(`${path}: ${errorMessage(error)}`);
  }
}

export function readToolSettings(resourcesDir) {
  const settings = readToolSettingsFile(resourcesDir);
  return {
    codemode: { enabled: settings.codemode?.enabled ?? true },
    plugins: Object.fromEntries(PLUGIN_IDS.map((id) => [id, settings.plugins?.[id] !== false])),
    narrationMode: isAgentNarrationMode(settings.narrationMode) ? settings.narrationMode : "auto",
    preamble: settings.preamble?.trim() || DEFAULT_AGENT_PREAMBLE,
    defaultPreamble: DEFAULT_AGENT_PREAMBLE,
  };
}

function writeToolSettings(resourcesDir, settings) {
  atomicWrite(join(resourcesDir, "tools-settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
}

export function setAgentPreamble(resourcesDir, preamble) {
  if (typeof preamble !== "string" || !preamble.trim()) throw new Error("Agent 身份不能为空。");
  const settings = readToolSettingsFile(resourcesDir);
  if (preamble.trim() === DEFAULT_AGENT_PREAMBLE) delete settings.preamble;
  else settings.preamble = preamble.trim();
  writeToolSettings(resourcesDir, settings);
}

export function setNarrationMode(resourcesDir, mode) {
  if (!isAgentNarrationMode(mode)) throw new Error("过程表述模式无效。");
  const settings = readToolSettingsFile(resourcesDir);
  settings.narrationMode = mode;
  writeToolSettings(resourcesDir, settings);
}

export function setCodemodeEnabled(resourcesDir, enabled) {
  if (typeof enabled !== "boolean") throw new Error("Code Mode 启用状态必须是布尔值。");
  const settings = readToolSettingsFile(resourcesDir);
  settings.codemode = { ...settings.codemode, enabled };
  writeToolSettings(resourcesDir, settings);
}

export function setPluginEnabled(resourcesDir, pluginId, enabled) {
  if (!PLUGIN_IDS.includes(pluginId) || typeof enabled !== "boolean") throw new Error("插件启用设置无效。");
  const settings = readToolSettingsFile(resourcesDir);
  settings.plugins = { ...settings.plugins, [pluginId]: enabled };
  writeToolSettings(resourcesDir, settings);
}

export function listGlobalSkills(resourcesDir, options = {}) {
  const roots = skillRoots(resourcesDir, options.cwd, options.builtinSkillsDir);
  const result = loadSkills({
    cwd: resourcesDir,
    agentDir: resourcesDir,
    skillPaths: roots.map(({ path }) => path).filter((path) => existsSync(path)),
    includeDefaults: false,
  });
  const globalSettings = readSkillSettings(globalSkillSettingsPath(resourcesDir));
  return {
    root: globalSkillsDirectory(resourcesDir),
    roots: roots.map(({ path }) => path),
    skills: result.skills.flatMap(({ name, description, filePath }) => {
      const identity = skillIdentity(filePath, roots);
      if (!identity) return [];
      const legacyDisabled = globalSettings.disabledSkills.has(name) && identity.source === "user";
      return [{
        id: identity.id,
        name,
        description,
        filePath,
        source: identity.source,
        enabled: identity.source === "project"
          || (!globalSettings.disabledSkillIds.has(identity.id) && !legacyDisabled),
      }];
    }),
    diagnostics: [
      ...result.diagnostics.map(({ message, path }) => path ? `${path}: ${message}` : message),
      ...(globalSettings.error ? [globalSettings.error] : []),
    ],
  };
}

export function setGlobalSkillEnabled(resourcesDir, skillId, enabled, options = {}) {
  if (typeof enabled !== "boolean") throw new Error("Skill 启用状态必须是布尔值。");
  const requestedId = typeof skillId === "string" ? skillId.trim() : "";
  if (!requestedId) throw new Error("Skill 标识不能为空。");
  const skills = listGlobalSkills(resourcesDir, options).skills;
  const selectedSkill = skills.find((skill) => skill.id === requestedId);
  if (!selectedSkill) {
    throw new Error("找不到要更新的 Skill。");
  }
  if (selectedSkill.source === "project") {
    throw new Error("项目级 Skill 默认启用，不能单独设置状态。");
  }

  const settingsPath = globalSkillSettingsPath(resourcesDir);
  const settings = readSkillSettings(settingsPath);
  if (settings.error) throw new Error(settings.error);
  const disabledSkillIds = new Set([...settings.disabledSkillIds].filter((id) => !id.startsWith("project:")));
  for (const skill of skills) {
    if (skill.source === "user" && settings.disabledSkills.has(skill.name)) {
      disabledSkillIds.add(skill.id);
    }
  }
  if (enabled) disabledSkillIds.delete(requestedId);
  else disabledSkillIds.add(requestedId);
  atomicWrite(settingsPath, `${JSON.stringify({
    disabledSkillIds: [...disabledSkillIds].sort(),
  }, null, 2)}\n`);
}

export function readGlobalMcpConfig(resourcesDir) {
  const globalPath = globalMcpConfigPath(resourcesDir);
  const globalConfig = readMcpConfigFile(globalPath);
  return {
    globalPath,
    text: globalConfig.text,
    ...(globalConfig.error ? { error: globalConfig.error } : {}),
  };
}

function readMcpConfigFile(path) {
  let text = "{\n  \"mcpServers\": {}\n}\n";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") return { text, error: `${path}: ${errorMessage(error)}` };
  }
  try {
    validateMcpConfigText(text);
    return { text };
  } catch (error) {
    return { text, error: `${path}: ${errorMessage(error)}` };
  }
}

export function saveGlobalMcpConfig(resourcesDir, text) {
  validateMcpConfigText(text);
  const path = globalMcpConfigPath(resourcesDir);
  atomicWrite(path, text.endsWith("\n") ? text : `${text}\n`);
}

// Only bundled plugins can contribute instructions, never the active workspace.
function loadPluginPrompts(plugins) {
  return PLUGIN_IDS.filter((id) => plugins[id])
    .map((name) => join(PLUGIN_DIRECTORY, name, "prompt.md"))
    .filter(existsSync)
    .map((file) => readFileSync(file, "utf8").trim())
    .filter(Boolean);
}

export async function createOmniResourceLoader({ cwd, agentDir, resourcesDir, builtinSkillsDir, openUrl, onManualCompactionPrepared }) {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const { codemode: { enabled: codemodeEnabled }, plugins, preamble } = readToolSettings(resourcesDir);
  const roots = skillRoots(resourcesDir, cwd, builtinSkillsDir);
  const globalSettings = readSkillSettings(globalSkillSettingsPath(resourcesDir));
  const skillPaths = roots.map(({ path }) => path).filter((path) => existsSync(path));
  const agentIdentity = {
    name: "omnibuddy-identity",
    factory(pi) {
      // Pi's full prompt override also removes tools and rules. Edit only the
      // relevant sections in the outgoing transcript, including resumed patches.
      pi.on("context_with_system", ({ messages }) => {
        for (const message of messages) {
          if (message.role !== "system" || !message.sections) continue;
          if ("preamble" in message.sections) message.sections.preamble = preamble;
          delete message.sections.docs;
        }
      });
    },
  };
  // Resolve the preference at turn start so cached sessions pick up changes without reloading tools.
  const narration = createNarrationExtension(() => readToolSettings(resourcesDir).narrationMode);
  const compaction = {
    name: "omnibuddy-compaction",
    factory(pi) {
      pi.on("session_before_compact", ({ reason }) => {
        if (reason === "manual") onManualCompactionPrepared?.();
      });
    },
  };
  const codemode = codemodeEnabled && {
    name: "codemode",
    builtin: true,
    replaceable: true,
    factory: createCodemodeExtension(),
  };
  const toolSearch = {
    name: "tool-search",
    builtin: true,
    replaceable: true,
    factory: createToolSearchExtension(),
  };
  const mcp = {
    name: "mcp",
    builtin: true,
    replaceable: true,
    factory: createMcpExtension({
      loadConfig: (context) => loadOmniMcpConfig({
        resourcesDir,
        codemodeEnabled,
        cwd: context.cwd,
        // The SDK trusts projects by default. Require an explicit decision before
        // starting a server command supplied by the project itself.
        projectTrusted: context.isProjectTrusted() && new ProjectTrustStore(agentDir).get(context.cwd) === true,
      }),
      updateConfig: (entry, patch) => updateGlobalMcpConfig(resourcesDir, entry, patch),
      openUrl,
      logPath: join(resourcesDir, "mcp.log"),
    }),
  };
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    appendSystemPromptOverride: (base) => [...base, ...loadPluginPrompts(plugins)],
    noSkills: true,
    additionalSkillPaths: skillPaths,
    skillsOverride: (result) => ({
      ...result,
      skills: result.skills.filter((skill) => {
        const identity = skillIdentity(skill.filePath, roots);
        if (!identity) return true;
        if (identity.source === "project") return true;
        const legacyDisabled = globalSettings.disabledSkills.has(skill.name) && identity.source === "user";
        return !globalSettings.disabledSkillIds.has(identity.id) && !legacyDisabled;
      }),
    }),
    extensionFactories: [...(codemode ? [codemode] : []), toolSearch, mcp, agentIdentity, narration, compaction],
  });
  await resourceLoader.reload();
  const defaultTools = settingsManager.getDefaultTools();
  const extraTools = ["grep", "find", "ls"];
  if (codemodeEnabled) extraTools.push("codemode");
  settingsManager.applyOverrides({
    defaultTools: defaultTools
      ? [...new Set([...defaultTools.filter((name) => name !== "codemode"), ...extraTools])]
      : extraTools.map((name) => `+${name}`),
  });
  // Pi restores a saved tool list on resume, independently of defaultTools.
  return {
    resourceLoader,
    settingsManager,
    ...(codemodeEnabled ? { tools: ["+codemode"] } : { excludeTools: ["codemode"] }),
  };
}

function globalSkillSettingsPath(resourcesDir) {
  return join(resourcesDir, "skills-settings.json");
}

function readSkillSettings(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { disabledSkillIds: new Set(), disabledSkills: new Set() };
    return { disabledSkillIds: new Set(), disabledSkills: new Set(), error: `${path}: ${errorMessage(error)}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { disabledSkillIds: new Set(), disabledSkills: new Set(), error: `${path}: ${errorMessage(error)}` };
  }
  if (!isRecord(parsed)
    || (parsed.disabledSkillIds !== undefined && (!Array.isArray(parsed.disabledSkillIds)
      || parsed.disabledSkillIds.some((id) => typeof id !== "string" || !id.trim())))
    || (parsed.disabledSkills !== undefined && (!Array.isArray(parsed.disabledSkills)
      || parsed.disabledSkills.some((name) => typeof name !== "string" || !name.trim())))) {
    return { disabledSkillIds: new Set(), disabledSkills: new Set(), error: `${path}: Skill 禁用设置格式无效。` };
  }
  return {
    disabledSkillIds: new Set(parsed.disabledSkillIds ?? []),
    disabledSkills: new Set(parsed.disabledSkills ?? []),
  };
}

function skillRoots(resourcesDir, cwd, systemDirectory = BUILTIN_SKILLS_DIRECTORY) {
  return [
    { id: "user:omnibuddy", source: "user", path: globalSkillsDirectory(resourcesDir) },
    { id: "user:agents", source: "user", path: piUserSkillsDirectory() },
    ...(cwd ? [{ id: projectSkillRootId(cwd), source: "project", path: projectSkillsDirectory(cwd) }] : []),
    { id: "builtin", source: "builtin", path: systemDirectory },
  ];
}

function projectSkillRootId(cwd) {
  let normalizedCwd = resolve(cwd).replace(/\\/g, "/").normalize("NFC");
  if (process.platform === "win32") normalizedCwd = normalizedCwd.toLowerCase();
  return `project:${createHash("sha256").update(normalizedCwd, "utf8").digest("hex")}`;
}

function skillIdentity(filePath, roots) {
  const absoluteFilePath = resolve(filePath);
  const root = roots.find((candidate) => {
    const pathFromRoot = relative(resolve(candidate.path), absoluteFilePath);
    return pathFromRoot === "" || (pathFromRoot !== ".."
      && !pathFromRoot.startsWith(`..${sep}`)
      && !isAbsolute(pathFromRoot));
  });
  if (!root) return undefined;
  const skillPath = relative(resolve(root.path), absoluteFilePath).split(sep).join("/");
  return { id: `${root.id}:${skillPath}`, source: root.source };
}

export function loadOmniMcpConfig({ resourcesDir, cwd, projectTrusted, codemodeEnabled = readToolSettings(resourcesDir).codemode.enabled }) {
  const servers = new Map();
  const errors = [];
  let autoEnableCodemode;
  readMcpFile(globalMcpConfigPath(resourcesDir), "global", servers, errors, (value) => {
    autoEnableCodemode = value;
  });

  const projectConfig = projectTrusted ? projectMcpConfigPath(cwd) : undefined;
  if (projectConfig) {
    readMcpFile(projectConfig, "project", servers, errors, (value) => {
      if (value !== undefined) autoEnableCodemode = value;
    });
  }

  // Apply the host setting after project overrides, only to this session's copy.
  if (!codemodeEnabled) {
    autoEnableCodemode = false;
    for (const { config } of servers.values()) {
      if ((config.exposure ?? "codemode") === "codemode") config.exposure = "hidden";
      for (const [name, exposure] of Object.entries(config.toolExposure ?? {})) {
        if (exposure === "codemode") config.toolExposure[name] = "hidden";
      }
      if (config.exposure === "hidden" && Object.values(config.toolExposure ?? {}).every((value) => value === "hidden")) {
        config.enabled = false;
      }
    }
  }

  return {
    servers: [...servers.values()],
    ...(autoEnableCodemode === undefined ? {} : { autoEnableCodemode }),
    errors,
    ...(projectConfig ? { projectConfig } : {}),
  };
}

function readMcpFile(path, scope, servers, errors, setAutoEnableCodemode) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") errors.push(`${path}: ${errorMessage(error)}`);
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    errors.push(`${path}: ${errorMessage(error)}`);
    return;
  }
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    errors.push(`${path}: expected an object with an mcpServers object`);
    return;
  }
  if (typeof parsed.autoEnableCodemode === "boolean") {
    setAutoEnableCodemode(parsed.autoEnableCodemode);
  } else if (parsed.autoEnableCodemode !== undefined) {
    errors.push(`${path}: autoEnableCodemode must be a boolean`);
  }

  for (const [name, rawConfig] of Object.entries(parsed.mcpServers ?? {})) {
    if (scope === "project" && isRecord(rawConfig)
      && rawConfig.command === undefined && rawConfig.url === undefined) {
      const globalEntry = servers.get(name);
      const overrideIssue = validateProjectOverride(name, rawConfig, globalEntry);
      if (overrideIssue) {
        errors.push(`${path}: ${overrideIssue}`);
        continue;
      }
      servers.set(name, {
        ...globalEntry,
        config: { ...globalEntry.config, ...rawConfig },
        override: path,
      });
      continue;
    }
    const issue = validateServerConfig(name, rawConfig, scope);
    if (issue) {
      errors.push(`${path}: ${issue}`);
      continue;
    }
    servers.set(name, {
      name,
      config: rawConfig,
      source: path,
      scope,
    });
  }
}

function validateMcpConfigText(text) {
  if (typeof text !== "string") throw new Error("MCP 配置必须是文本。");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`JSON 格式无效：${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) throw new Error("MCP 配置根节点必须是对象。");
  if (parsed.autoEnableCodemode !== undefined && typeof parsed.autoEnableCodemode !== "boolean") {
    throw new Error("autoEnableCodemode 必须是布尔值。");
  }
  if (parsed.mcpServers === undefined) return;
  if (!isRecord(parsed.mcpServers)) throw new Error("mcpServers 必须是对象。");
  for (const [name, config] of Object.entries(parsed.mcpServers)) {
    const issue = validateServerConfig(name, config, "global");
    if (issue) throw new Error(issue);
  }
}

function validateServerConfig(name, rawConfig, scope) {
  if (!name.trim()) return "MCP server 名称不能为空。";
  if (!isRecord(rawConfig)) return `server「${name}」配置必须是对象。`;
  const hasCommand = typeof rawConfig.command === "string" && rawConfig.command.trim() !== "";
  const hasUrl = typeof rawConfig.url === "string" && rawConfig.url.trim() !== "";
  if (hasCommand === hasUrl) return `server「${name}」必须且只能配置 command 或 url。`;
  if (scope === "project" && hasUrl && isRecord(rawConfig.auth) && rawConfig.auth.provider) {
    return `server「${name}」的 auth.provider 只能配置在全局 MCP 文件中。`;
  }
  if (rawConfig.enabled !== undefined && typeof rawConfig.enabled !== "boolean") {
    return `server「${name}」的 enabled 必须是布尔值。`;
  }
  if (rawConfig.exposure !== undefined && !["codemode", "deferred", "direct", "hidden"].includes(rawConfig.exposure)) {
    return `server「${name}」的 exposure 无效。`;
  }
  if (rawConfig.toolExposure !== undefined && !isRecord(rawConfig.toolExposure)) {
    return `server「${name}」的 toolExposure 必须是对象。`;
  }
  if (isRecord(rawConfig.toolExposure) && Object.values(rawConfig.toolExposure).some(
    (exposure) => !["codemode", "deferred", "direct", "hidden"].includes(exposure),
  )) {
    return `server「${name}」的 toolExposure 包含无效值。`;
  }
  if (rawConfig.args !== undefined && (!Array.isArray(rawConfig.args) || rawConfig.args.some((value) => typeof value !== "string"))) {
    return `server「${name}」的 args 必须是字符串数组。`;
  }
  if (rawConfig.env !== undefined && (!isRecord(rawConfig.env) || Object.values(rawConfig.env).some((value) => typeof value !== "string"))) {
    return `server「${name}」的 env 必须是字符串映射。`;
  }
  if (rawConfig.headers !== undefined && (!isRecord(rawConfig.headers) || Object.values(rawConfig.headers).some((value) => typeof value !== "string"))) {
    return `server「${name}」的 headers 必须是字符串映射。`;
  }
  if (rawConfig.description !== undefined && typeof rawConfig.description !== "string") {
    return `server「${name}」的 description 必须是字符串。`;
  }
  if (rawConfig.timeout !== undefined && (typeof rawConfig.timeout !== "number" || !Number.isFinite(rawConfig.timeout) || rawConfig.timeout <= 0)) {
    return `server「${name}」的 timeout 必须是正数。`;
  }
  return undefined;
}

function validateProjectOverride(name, config, globalEntry) {
  if (!globalEntry) return `server「${name}」没有全局定义，项目配置需要提供 command 或 url。`;
  return validateProjectOverrideShape(name, config);
}

function validateProjectOverrideShape(name, config) {
  if (Object.keys(config).some((key) => !["enabled", "exposure", "toolExposure"].includes(key))) {
    return `server「${name}」的项目覆盖只能设置 enabled、exposure 和 toolExposure。`;
  }
  if (config.enabled !== undefined && typeof config.enabled !== "boolean") {
    return `server「${name}」的 enabled 必须是布尔值。`;
  }
  if (config.exposure !== undefined && !["codemode", "deferred", "direct", "hidden"].includes(config.exposure)) {
    return `server「${name}」的 exposure 无效。`;
  }
  if (config.toolExposure !== undefined && !isRecord(config.toolExposure)) {
    return `server「${name}」的 toolExposure 必须是对象。`;
  }
  if (isRecord(config.toolExposure) && Object.values(config.toolExposure).some(
    (exposure) => !["codemode", "deferred", "direct", "hidden"].includes(exposure),
  )) {
    return `server「${name}」的 toolExposure 包含无效值。`;
  }
  return undefined;
}

function updateGlobalMcpConfig(resourcesDir, entry, patch) {
  if (entry.scope === "project" || entry.override) {
    throw new Error("项目 MCP 配置由项目目录提供，只能在项目中修改。");
  }
  const path = entry.source || globalMcpConfigPath(resourcesDir);
  const current = readGlobalMcpConfig(resourcesDir);
  const parsed = JSON.parse(current.text);
  const server = parsed.mcpServers?.[entry.name];
  if (!isRecord(server)) throw new Error(`全局 MCP 配置中找不到 server「${entry.name}」。`);
  if (patch.enabled !== undefined) {
    if (patch.enabled) delete server.enabled;
    else server.enabled = false;
  }
  if (patch.exposure !== undefined) {
    if (patch.exposure === "codemode") delete server.exposure;
    else server.exposure = patch.exposure;
  }
  atomicWrite(path, `${JSON.stringify(parsed, null, 2)}\n`);
}

function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, text, { encoding: "utf8", mode: 0o600 });
    renameSync(temporaryPath, path);
  } catch (error) {
    try {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    } catch {
      // Preserve the original write error.
    }
    throw error;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
