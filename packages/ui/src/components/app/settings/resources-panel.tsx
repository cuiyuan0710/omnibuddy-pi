import type {
  AgentMcpConfigView,
  AgentNarrationMode,
  AgentSkillsList,
  AgentSkillSource,
  AgentToolSettings,
  AgentResourceSettingsControls,
  ModelSettingsTarget,
  RemoteHostSummary,
  UiRuntime,
  WorkspaceProject,
} from "@omnibuddy/contracts";
import {
  Monitor,
  Plus,
  Server,
  Trash2,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { AnimatedRefreshIcon } from "@/components/ui/animated-refresh-icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { diagramPlugins } from "@/plugins";
import { SegmentedSettingRow } from "./segmented-setting-row";
import { SettingsItemActions, SettingsRemovalDialog } from "./settings-removal";
import { useSettingsCache, type SettingsCache } from "./use-settings-cache";

interface ResourceSettingsPanelProps {
  runtime: UiRuntime;
  resourceType: keyof typeof RESOURCE_LABELS;
  toolCache: SettingsCache<AgentToolSettings>;
  hosts: RemoteHostSummary[];
  hostsLoading: boolean;
  targetKey: string;
  onTargetChange: (targetKey: string) => void;
}

type McpEditor = { targetKey: string; serverName?: string };

const RESOURCE_LABELS = {
  tools: { name: "智能体", suffix: "Agent" },
  plugins: { name: "图表与图示", suffix: "" },
  skills: { name: "技能", suffix: "Skills" },
  mcp: { name: "连接器", suffix: "MCP" },
};

export function ResourceLabel({ type }: { type: ResourceSettingsPanelProps["resourceType"] }) {
  const { name, suffix } = RESOURCE_LABELS[type];
  return (
    <span>
      {name}
      {suffix && <span className="text-[length:calc(1em_-_2px)] font-normal text-muted-foreground"> {suffix}</span>}
    </span>
  );
}

const NARRATION_OPTIONS: { value: AgentNarrationMode; label: string; description: string }[] = [
  { value: "auto", label: "自动", description: "根据任务需要，适时说明进展和重要发现。" },
  { value: "concise", label: "简洁", description: "直接推进任务，只在必要时说明情况。" },
  { value: "detailed", label: "详细", description: "主动说明执行思路、阶段进展和关键决策的依据。" },
];

const EMPTY_MCP_CONFIG = "{\n  \"mcpServers\": {}\n}\n";
const MCP_EXPOSURES = ["direct", "deferred", "codemode"] as const;
type McpExposure = (typeof MCP_EXPOSURES)[number];
type McpTransport = "command" | "url";
const MCP_EXPOSURE_LABELS: Record<McpExposure, string> = {
  direct: "直接",
  deferred: "按需激活",
  codemode: "仅脚本",
};
const MCP_EXPOSURE_DESCRIPTIONS: Record<McpExposure, string> = {
  deferred: "按需激活（deferred）：工具不进模型工具表，模型用 tool_search 找到后调用 —— 省上下文，推荐。",
  codemode: "仅脚本（codemode）：适合返回大量数据的工具。关闭 Code Mode 后，这些工具将暂停使用。",
  direct: "直接（direct）：工具直接进模型工具表，最省事但最占上下文。",
};

interface McpServerEditorValue {
  name: string;
  transport: McpTransport;
  command: string;
  args: string;
  env: McpStringMapEntry[];
  url: string;
  headers: McpStringMapEntry[];
  description: string;
  exposure: McpExposure;
  exposureChanged: boolean;
  hasUnsupportedExposure: boolean;
}

interface McpStringMapEntry {
  key: string;
  value: string;
}

interface McpServerRow {
  name: string;
  command?: string;
  args: string[];
  url?: string;
  description?: string;
  enabled: boolean;
  exposure: string;
  source: "user";
}

const mcpServerEditorSchema = z.object({
  name: z.string().trim().min(1, "请输入服务器名称。"),
  transport: z.enum(["command", "url"]),
  command: z.string(),
  args: z.string(),
  env: z.array(z.object({ key: z.string(), value: z.string() })),
  url: z.string(),
  headers: z.array(z.object({ key: z.string(), value: z.string() })),
  description: z.string().trim(),
  exposure: z.enum(MCP_EXPOSURES),
  exposureChanged: z.boolean(),
  hasUnsupportedExposure: z.boolean(),
}).superRefine((value, context) => {
  if (value.transport === "command") {
    if (!value.command.trim()) {
      context.addIssue({ code: "custom", path: ["command"], message: "请输入启动命令。" });
    } else if (/[\r\n\0]/u.test(value.command)) {
      context.addIssue({ code: "custom", path: ["command"], message: "启动命令不能包含换行或空字符。" });
    }
    if (/[\r\n\0]/u.test(value.args)) {
      context.addIssue({ code: "custom", path: ["args"], message: "参数请使用单行输入，且不能包含空字符。" });
    }
    validateMcpStringMap(value.env, "env", context);
    return;
  }

  validateMcpStringMap(value.headers, "headers", context);

  const url = value.url.trim();
  if (!url) {
    context.addIssue({ code: "custom", path: ["url"], message: "请输入 MCP 服务器地址。" });
    return;
  }
  try {
    const parsedUrl = new URL(url);
    if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || !parsedUrl.hostname) {
      context.addIssue({ code: "custom", path: ["url"], message: "请输入有效的 HTTP(S) 地址。" });
    }
  } catch {
    context.addIssue({ code: "custom", path: ["url"], message: "请输入有效的 HTTP(S) 地址。" });
  }
});

const SKILL_SOURCE_LABELS: Record<AgentSkillSource, string> = {
  builtin: "系统内置",
  user: "用户级",
  project: "项目级",
};
const MCP_SOURCE_LABELS = { user: "用户级" } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMcpConfigText(text: string): { servers: McpServerRow[]; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { servers: [], error: errorMessage(error) };
  }
  if (!isRecord(parsed)) return { servers: [], error: "MCP 服务器配置结构无效。" };
  if (parsed.mcpServers === undefined) return { servers: [] };
  if (!isRecord(parsed.mcpServers)) return { servers: [], error: "MCP 服务器列表结构无效。" };

  const servers: McpServerRow[] = [];
  for (const [name, value] of Object.entries(parsed.mcpServers)) {
    if (!isRecord(value)) continue;
    servers.push({
      name,
      ...(typeof value.command === "string" ? { command: value.command } : {}),
      args: Array.isArray(value.args) ? value.args.filter((argument): argument is string => typeof argument === "string") : [],
      ...(typeof value.url === "string" ? { url: value.url } : {}),
      ...(typeof value.description === "string" ? { description: value.description } : {}),
      enabled: value.enabled !== false,
      exposure: typeof value.exposure === "string" ? value.exposure : "codemode",
      source: "user",
    });
  }
  return { servers };
}

function mcpEditorValue(text: string, name?: string): McpServerEditorValue {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const mcpServers = isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
  const entry = name && isRecord(mcpServers[name]) ? mcpServers[name] as Record<string, unknown> : undefined;
  const rawExposure = entry?.exposure;
  const defaultExposure = name ? "codemode" : "deferred";
  const exposure = MCP_EXPOSURES.includes(rawExposure as McpExposure) ? rawExposure as McpExposure : defaultExposure;
  return {
    name: name ?? "",
    transport: typeof entry?.url === "string" ? "url" : "command",
    command: typeof entry?.command === "string" ? entry.command : "",
    args: Array.isArray(entry?.args) ? entry.args.filter((argument): argument is string => typeof argument === "string").join(" ") : "",
    env: mcpStringMapEntries(entry?.env),
    url: typeof entry?.url === "string" ? entry.url : "",
    headers: mcpStringMapEntries(entry?.headers),
    description: typeof entry?.description === "string" ? entry.description : "",
    exposure,
    exposureChanged: false,
    hasUnsupportedExposure: typeof rawExposure === "string" && !MCP_EXPOSURES.includes(rawExposure as McpExposure),
  };
}

function mcpStringMapEntries(value: unknown): McpStringMapEntry[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, entryValue]) => (
    typeof entryValue === "string" ? [{ key, value: entryValue }] : []
  ));
}

function mcpStringMap(entries: McpStringMapEntry[]): Record<string, string> {
  return Object.fromEntries(entries.flatMap(({ key, value }) => {
    const trimmedKey = key.trim();
    return trimmedKey ? [[trimmedKey, value] as const] : [];
  }));
}

function validateMcpStringMap(
  entries: McpStringMapEntry[],
  field: "env" | "headers",
  context: z.RefinementCtx,
): void {
  const seenKeys = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const key = entry.key.trim();
    if (!key) {
      if (entry.value !== "") {
        context.addIssue({
          code: "custom",
          path: [field, index, "key"],
          message: field === "env" ? "请输入环境变量名称。" : "请输入请求头名称。",
        });
      }
    } else {
      if (/[=\r\n\0]/u.test(key) || (field === "headers" && !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(key))) {
        context.addIssue({
          code: "custom",
          path: [field, index, "key"],
          message: field === "env" ? "环境变量名称不能包含等号或换行。" : "请求头名称格式无效。",
        });
      }
      const normalizedKey = field === "headers" ? key.toLowerCase() : key;
      if (seenKeys.has(normalizedKey)) {
        context.addIssue({
          code: "custom",
          path: [field, index, "key"],
          message: field === "env" ? "环境变量名称不能重复。" : "请求头名称不能重复。",
        });
      } else {
        seenKeys.add(normalizedKey);
      }
    }
    if (/[\r\n\0]/u.test(entry.value)) {
      context.addIssue({
        code: "custom",
        path: [field, index, "value"],
        message: "值不能包含换行或空字符。",
      });
    }
  }
}

function mcpServerNameExists(text: string, name: string): boolean {
  const parsed: unknown = JSON.parse(text);
  return isRecord(parsed)
    && isRecord(parsed.mcpServers)
    && Object.hasOwn(parsed.mcpServers, name);
}

function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.join(".");
    if (path && !fieldErrors[path]) fieldErrors[path] = issue.message;
  }
  return fieldErrors;
}

function updateMcpConfigText(text: string, value: McpServerEditorValue, originalName?: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`服务器配置格式有误：${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) throw new Error("MCP 服务器配置结构无效。");
  if (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers)) {
    throw new Error("MCP 服务器列表结构无效。");
  }

  const name = value.name.trim();
  if (!originalName && !/^[A-Za-z0-9._-]+$/u.test(name)) {
    throw new Error("服务器名称只能包含字母、数字、点、下划线和连字符。");
  }
  const servers = { ...(isRecord(parsed.mcpServers) ? parsed.mcpServers : {}) };
  const key = originalName ?? name;
  if (!originalName && Object.hasOwn(servers, name)) throw new Error(`服务器「${name}」已存在。`);
  const existing = isRecord(servers[key]) ? servers[key] : {};
  const entry: Record<string, unknown> = { ...existing };

  if (value.transport === "command") {
    const command = value.command.trim();
    if (!command) throw new Error("请输入启动命令。");
    entry.command = command;
    delete entry.url;
    const args = value.args.trim().split(/\s+/u).filter(Boolean);
    if (args.length) entry.args = args;
    else delete entry.args;
    const env = mcpStringMap(value.env);
    if (Object.keys(env).length) entry.env = env;
    else delete entry.env;
    delete entry.headers;
  } else {
    const url = value.url.trim();
    if (!url) throw new Error("请输入 MCP 服务器地址。");
    entry.url = url;
    delete entry.command;
    delete entry.args;
    const headers = mcpStringMap(value.headers);
    if (Object.keys(headers).length) entry.headers = headers;
    else delete entry.headers;
    delete entry.env;
  }

  const description = value.description.trim();
  if (description) entry.description = description;
  else delete entry.description;
  if (!originalName || value.exposureChanged) entry.exposure = value.exposure;

  servers[key] = entry;
  parsed.mcpServers = servers;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function removeMcpConfigServer(text: string, name: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`服务器配置格式有误：${errorMessage(error)}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) throw new Error("MCP 服务器列表结构无效。");
  const servers = { ...parsed.mcpServers };
  delete servers[name];
  parsed.mcpServers = servers;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function setMcpConfigServerEnabled(text: string, name: string, enabled: boolean): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`服务器配置格式有误：${errorMessage(error)}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers) || !isRecord(parsed.mcpServers[name])) {
    throw new Error(`找不到服务器「${name}」。`);
  }
  const entry = { ...parsed.mcpServers[name] };
  if (enabled) delete entry.enabled;
  else entry.enabled = false;
  parsed.mcpServers = { ...parsed.mcpServers, [name]: entry };
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function targetForKey(key: string): ModelSettingsTarget {
  return key === "local"
    ? { kind: "local" }
    : { kind: "remote", hostId: key.slice("remote:".length) };
}

function controlsFor(runtime: UiRuntime, targetKey: string): AgentResourceSettingsControls | undefined {
  return runtime.resourceSettings?.forTarget(targetForKey(targetKey));
}

function isHostReady(host: RemoteHostSummary): boolean {
  return host.status === "connected" && host.runtimeStatus === "ready";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Batch overflow checks after layout without cloning nodes or copying computed styles.
const descriptionListeners = new WeakMap<Element, (truncated: boolean) => void>();
let descriptionObserver: ResizeObserver | undefined;

const SkillDescription = memo(function SkillDescription({ text }: { text: string }) {
  const descriptionRef = useRef<HTMLParagraphElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  useEffect(() => {
    const element = descriptionRef.current;
    if (!element) return;
    descriptionObserver ??= new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (target.clientHeight > 0) {
          descriptionListeners.get(target)?.(target.scrollHeight > target.clientHeight + 1);
        }
      }
    });
    descriptionListeners.set(element, setIsTruncated);
    descriptionObserver.observe(element);
    return () => {
      descriptionObserver?.unobserve(element);
      descriptionListeners.delete(element);
    };
  }, [text]);

  const description = (
    <p
      ref={descriptionRef}
      tabIndex={isTruncated ? 0 : undefined}
      className="mt-1 min-w-0 max-w-full line-clamp-2 whitespace-pre-line break-words text-xs leading-5 text-muted-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {text}
    </p>
  );

  return (
    <Tooltip disabled={!isTruncated}>
      <TooltipTrigger render={description} />
      <TooltipContent
        positionMethod="fixed"
        side="top"
        align="center"
        className="block w-[calc(var(--anchor-width)+1.625rem)] max-h-[min(70vh,32rem,var(--available-height))] max-w-[calc(100vw-2rem)] no-scrollbar overscroll-contain overflow-y-auto whitespace-pre-wrap break-words leading-5"
      >
        {text}
      </TooltipContent>
    </Tooltip>
  );
});

function McpServerEditor({
  configText,
  serverName,
  targetAvailable,
  onCancel,
  onSave,
}: {
  configText: string;
  serverName?: string;
  targetAvailable: boolean;
  onCancel: () => void;
  onSave: (value: McpServerEditorValue, originalName?: string) => Promise<boolean>;
}) {
  const [form, setForm] = useState<McpServerEditorValue>(() => mcpEditorValue(configText, serverName));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  function updateForm(patch: Partial<McpServerEditorValue>): void {
    setForm((current) => ({ ...current, ...patch }));
    const fieldsToClear = new Set(Object.keys(patch));
    if (patch.transport !== undefined) {
      fieldsToClear.add("command");
      fieldsToClear.add("args");
      fieldsToClear.add("url");
      fieldsToClear.add("env");
      fieldsToClear.add("headers");
    }
    setFieldErrors((current) => Object.fromEntries(
      Object.entries(current).filter(([field]) => (
        ![...fieldsToClear].some((parentField) => field === parentField || field.startsWith(`${parentField}.`))
      )),
    ));
  }

  function updateStringMap(
    field: "env" | "headers",
    entries: McpStringMapEntry[],
  ): void {
    updateForm(field === "env" ? { env: entries } : { headers: entries });
  }

  function renderStringMapEditor(field: "env" | "headers", label: string, addLabel: string) {
    const entries = form[field];
    return (
      <div className="space-y-2">
        <div className="space-y-1">
          <span className="text-sm font-medium">{label}</span>
          <p className="text-xs text-muted-foreground">
            每项填写名称和值，留空的项目不会写入配置。值支持 Pi 的 <code>{'${NAME}'}</code> 环境变量引用和 <code>!command</code> 动态取值。
          </p>
        </div>
        {entries.map((entry, index) => {
          const keyError = fieldErrors[`${field}.${index}.key`];
          const valueError = fieldErrors[`${field}.${index}.value`];
          const keyId = `mcp-${field}-${index}-key`;
          const valueId = `mcp-${field}-${index}-value`;
          const nextEntries = (patch: Partial<McpStringMapEntry>) => entries.map((currentEntry, currentIndex) => (
            currentIndex === index ? { ...currentEntry, ...patch } : currentEntry
          ));
          return (
            <div key={`${field}-${index}`} className="flex min-w-0 items-start gap-2">
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
                <div className="min-w-0 space-y-1">
                  <Input
                    id={keyId}
                    value={entry.key}
                    onChange={(event) => updateStringMap(field, nextEntries({ key: event.currentTarget.value }))}
                    aria-label={`${label}第 ${index + 1} 项名称`}
                    aria-invalid={Boolean(keyError)}
                    aria-describedby={keyError ? `${keyId}-error` : undefined}
                    placeholder={field === "env" ? "变量名" : "请求头名称"}
                    className="font-mono text-xs"
                  />
                  {keyError ? <p id={`${keyId}-error`} role="alert" className="text-xs text-destructive">{keyError}</p> : null}
                </div>
                <div className="min-w-0 space-y-1">
                  <Input
                    id={valueId}
                    value={entry.value}
                    onChange={(event) => updateStringMap(field, nextEntries({ value: event.currentTarget.value }))}
                    aria-label={`${label}第 ${index + 1} 项值`}
                    aria-invalid={Boolean(valueError)}
                    aria-describedby={valueError ? `${valueId}-error` : undefined}
                    placeholder="值"
                    className="font-mono text-xs"
                  />
                  {valueError ? <p id={`${valueId}-error`} role="alert" className="text-xs text-destructive">{valueError}</p> : null}
                </div>
              </div>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`删除${label}第 ${index + 1} 项`}
                title={`删除${label}`}
                onClick={() => updateStringMap(field, entries.filter((_, currentIndex) => currentIndex !== index))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          );
        })}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => updateStringMap(field, [...entries, { key: "", value: "" }])}
        >
          <Plus aria-hidden="true" />
          {addLabel}
        </Button>
      </div>
    );
  }

  async function save(): Promise<void> {
    if (saving) return;
    const schema = serverName
      ? mcpServerEditorSchema
      : mcpServerEditorSchema.superRefine((value, context) => {
        if (!/^[A-Za-z0-9._-]+$/u.test(value.name)) {
          context.addIssue({
            code: "custom",
            path: ["name"],
            message: "名称只能包含英文字母、数字、点、下划线和连字符。",
          });
        }
      });
    const validation = schema.safeParse(form);
    if (!validation.success) {
      setFieldErrors(zodFieldErrors(validation.error));
      toast.error("MCP 服务器设置未通过校验", { description: "请检查标红字段后重试。" });
      return;
    }
    if (!serverName && mcpServerNameExists(configText, validation.data.name)) {
      setFieldErrors({ name: `服务器「${validation.data.name}」已存在。` });
      toast.error("MCP 服务器设置未通过校验", { description: "服务器名称已被使用。" });
      return;
    }
    try {
      setSaving(true);
      const saved = await onSave(validation.data, serverName);
      if (saved) onCancel();
    } catch (reason) {
      toast.error("MCP 服务器未保存", { description: errorMessage(reason) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScrollArea className="h-full min-h-0 min-w-0 flex-1">
        <div className="space-y-4 px-4 pb-4 sm:px-5 sm:pb-5">
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <div className="space-y-2">
              <label htmlFor="mcp-server-name" className="text-sm font-medium">
                服务器名称
              </label>
              <Input
                id="mcp-server-name"
                value={form.name}
                disabled={Boolean(serverName)}
                onChange={(event) => updateForm({ name: event.currentTarget.value })}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? "mcp-server-name-error" : "mcp-server-name-help"}
                placeholder="例如 github"
              />
              {fieldErrors.name ? (
                <p id="mcp-server-name-error" role="alert" className="text-xs text-destructive">{fieldErrors.name}</p>
              ) : <p id="mcp-server-name-help" className="text-xs text-muted-foreground">
                名称只能包含英文字母、数字、点、下划线和连字符。
              </p>}
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium">连接方式</span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={form.transport === "command" ? "secondary" : "outline"}
                  onClick={() => updateForm({ transport: "command" })}
                >
                  本地命令
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={form.transport === "url" ? "secondary" : "outline"}
                  onClick={() => updateForm({ transport: "url" })}
                >
                  远程 URL
                </Button>
              </div>
            </div>

            {form.transport === "command" ? (
              <>
                <div className="space-y-2">
                  <label htmlFor="mcp-server-command" className="text-sm font-medium">
                    启动命令
                  </label>
                  <Input
                    id="mcp-server-command"
                    value={form.command}
                    onChange={(event) => updateForm({ command: event.currentTarget.value })}
                    aria-invalid={Boolean(fieldErrors.command)}
                    aria-describedby={fieldErrors.command ? "mcp-server-command-error" : undefined}
                    placeholder="npx"
                  />
                  {fieldErrors.command ? <p id="mcp-server-command-error" role="alert" className="text-xs text-destructive">{fieldErrors.command}</p> : null}
                </div>
                <div className="space-y-2">
                  <label htmlFor="mcp-server-args" className="text-sm font-medium">
                    参数
                  </label>
                  <Input
                    id="mcp-server-args"
                    value={form.args}
                    onChange={(event) => updateForm({ args: event.currentTarget.value })}
                    placeholder="-y @modelcontextprotocol/server-everything"
                    aria-invalid={Boolean(fieldErrors.args)}
                    aria-describedby={fieldErrors.args ? "mcp-server-args-error" : undefined}
                    className="font-mono text-xs"
                  />
                  {fieldErrors.args ? <p id="mcp-server-args-error" role="alert" className="text-xs text-destructive">{fieldErrors.args}</p> : null}
                </div>
                {renderStringMapEditor("env", "环境变量", "添加环境变量")}
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <label htmlFor="mcp-server-url" className="text-sm font-medium">
                    服务器 URL
                  </label>
                  <Input
                    id="mcp-server-url"
                    value={form.url}
                    onChange={(event) => updateForm({ url: event.currentTarget.value })}
                    aria-invalid={Boolean(fieldErrors.url)}
                    aria-describedby={fieldErrors.url ? "mcp-server-url-error" : undefined}
                    placeholder="https://example.com/mcp"
                  />
                  {fieldErrors.url ? <p id="mcp-server-url-error" role="alert" className="text-xs text-destructive">{fieldErrors.url}</p> : null}
                </div>
                {renderStringMapEditor("headers", "请求头", "添加请求头")}
              </>
            )}

            <div className="space-y-2">
              <label htmlFor="mcp-server-description" className="text-sm font-medium">
                说明
              </label>
              <Input
                id="mcp-server-description"
                value={form.description}
                onChange={(event) => updateForm({ description: event.currentTarget.value })}
                placeholder="可选"
              />
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium">
                工具暴露方式
              </span>
              <div role="group" aria-label="工具暴露方式" className="flex flex-wrap gap-2">
                {MCP_EXPOSURES.map((exposure) => (
                  <Button
                    key={exposure}
                    type="button"
                    size="sm"
                    variant={(!form.hasUnsupportedExposure || form.exposureChanged) && form.exposure === exposure ? "secondary" : "outline"}
                    aria-pressed={(!form.hasUnsupportedExposure || form.exposureChanged) && form.exposure === exposure}
                    onClick={() => updateForm({ exposure, exposureChanged: true })}
                  >
                    {MCP_EXPOSURE_LABELS[exposure]}
                  </Button>
                ))}
              </div>
              {(!form.hasUnsupportedExposure || form.exposureChanged) ? (
                <p className="text-xs text-muted-foreground">{MCP_EXPOSURE_DESCRIPTIONS[form.exposure]}</p>
              ) : null}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2 border-border/70 pt-3">
            <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
              取消
            </Button>
            <Button type="button" disabled={saving || !targetAvailable} onClick={() => void save()}>
              {saving ? "正在保存" : "保存服务器"}
            </Button>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}

function AgentPreambleSetting({ settings, busy, onSave }: {
  settings: AgentToolSettings;
  busy: boolean;
  onSave: (preamble: string) => void;
}) {
  const [draft, setDraft] = useState(settings.preamble);
  const preamble = draft.trim();
  return (
    <div className="space-y-1">
      <div>
        <label htmlFor="agent-preamble" className="block text-sm font-medium">Agent 身份</label>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          描述 Agent 的角色和职责。保存后，这台主机上的所有对话从下一轮起使用新身份。
        </p>
      </div>
      <Textarea
        id="agent-preamble"
        className="min-h-28 resize-y leading-6 transition-none focus-visible:ring-0 aria-invalid:ring-0"
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || draft === settings.defaultPreamble}
          onClick={() => setDraft(settings.defaultPreamble)}
        >
          恢复默认
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy || !preamble || preamble === settings.preamble}
          onClick={() => onSave(preamble)}
        >
          保存
        </Button>
      </div>
    </div>
  );
}

function AgentSwitch({ name, title = name, description, ...switchProps }: {
  name: string;
  title?: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      <Switch
        aria-label={name}
        className="transition-none [&_[data-slot=switch-thumb]]:transition-none"
        {...switchProps}
      />
    </div>
  );
}

function CodeModeSetting({ enabled, busy, targetTitle, onChange }: {
  enabled: boolean;
  busy: boolean;
  targetTitle: string;
  onChange: (enabled: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <AgentSwitch
        name="Code Mode"
        title="Code Mode（脚本执行）"
        description="让 Agent 在沙箱中用 JavaScript 调用多个工具，筛选并汇总结果。"
        checked={enabled}
        disabled={busy}
        onCheckedChange={(next) => next ? onChange(true) : setConfirming(true)}
      />
      <SettingsRemovalDialog
        open={confirming}
        busy={busy}
        title={`关闭${targetTitle}的 Code Mode？`}
        description="从下一轮对话起，这台主机所有项目的「仅脚本」MCP 工具将暂停，配置会保留。其他工具和正在运行的任务不受影响。"
        action="关闭 Code Mode"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onChange(false);
        }}
      />
    </>
  );
}

export function ResourceSettingsPanel({ active, project, ...props }: ResourceSettingsPanelProps & {
  active: boolean;
  project?: WorkspaceProject;
}) {
  const { hosts, runtime, resourceType } = props;
  const [mcpEditor, setMcpEditor] = useState<McpEditor | null>(null);
  // Skills can change the shared host while an MCP draft is hidden.
  const targetKey = mcpEditor?.targetKey ?? props.targetKey;
  const skillCache = useSettingsCache<AgentSkillsList>();
  const mcpCache = useSettingsCache<AgentMcpConfigView>();
  const queues = useRef(new Map<string, Promise<void>>());
  // Keep reads and edits in order for each host without locking the whole panel.
  const enqueueForTarget = useCallback(<T,>(task: () => Promise<T>) => {
    const previous = queues.current.get(targetKey) ?? Promise.resolve();
    const result = previous.then(task);
    queues.current.set(targetKey, result.then(() => undefined, () => undefined));
    return result;
  }, [targetKey]);
  const selectedHost = hosts.find((host) => `remote:${host.id}` === targetKey);
  const targetAvailable = targetKey === "local" || Boolean(selectedHost && isHostReady(selectedHost));
  const skillProjectId = project && targetKey === (project.hostId ? `remote:${project.hostId}` : "local")
    ? project.id
    : undefined;
  const skillKey = JSON.stringify([targetKey, skillProjectId]);
  const activeControls = useMemo(() => controlsFor(runtime, targetKey), [runtime, targetKey]);
  const { load: loadTools } = props.toolCache;
  const { load: loadSkills } = skillCache;
  const { load: loadMcp } = mcpCache;
  const refresh = useCallback(async (force = false) => {
    if (!targetAvailable || !activeControls) return;
    try {
      if (resourceType === "tools" || resourceType === "plugins") {
        await enqueueForTarget(() => loadTools(targetKey, () => activeControls.readToolSettings(), force));
      } else if (resourceType === "skills") {
        await loadSkills(skillKey, () => activeControls.listSkills(skillProjectId), force);
      } else {
        await enqueueForTarget(() => loadMcp(targetKey, () => activeControls.readMcpConfig(), force));
      }
    } catch (error) {
      const message = {
        tools: "智能体设置读取失败",
        plugins: "图表与图示设置读取失败",
        skills: "技能目录读取失败",
        mcp: "连接器配置读取失败",
      };
      toast.error(message[resourceType], { description: errorMessage(error) });
    }
  }, [activeControls, enqueueForTarget, loadMcp, loadSkills, loadTools, resourceType, skillKey, skillProjectId, targetAvailable, targetKey]);

  useEffect(() => {
    if (active && !mcpEditor) void refresh();
  }, [active, mcpEditor, refresh]);

  useEffect(() => {
    if (!active || resourceType !== "mcp" || !targetAvailable || !activeControls) return;
    void loadTools(targetKey, () => activeControls.readToolSettings()).catch((error) => {
      toast.error("智能体设置读取失败", { description: errorMessage(error) });
    });
  }, [active, activeControls, loadTools, resourceType, targetAvailable, targetKey]);

  return (
    <ResourceSettingsView
      {...props}
      targetKey={targetKey}
      mcpEditor={mcpEditor}
      setMcpEditor={setMcpEditor}
      enqueueForTarget={enqueueForTarget}
      activeControls={activeControls}
      targetTitle={targetKey === "local" ? runtime.cloud ? "官方云端环境" : "本机" : selectedHost?.label ?? "远程主机"}
      targetAvailable={targetAvailable}
      skillKey={skillKey}
      skillProjectId={skillProjectId}
      skillCache={skillCache}
      mcpCache={mcpCache}
      refresh={refresh}
    />
  );
}

const ResourceSettingsView = memo(function ResourceSettingsView({
  runtime, resourceType, hosts, hostsLoading, targetKey, onTargetChange, activeControls, targetTitle, targetAvailable,
  skillKey, skillProjectId, skillCache, toolCache, mcpCache, mcpEditor, setMcpEditor, enqueueForTarget, refresh,
}: ResourceSettingsPanelProps & {
  activeControls?: AgentResourceSettingsControls;
  targetTitle: string;
  targetAvailable: boolean;
  skillKey: string;
  skillProjectId?: string;
  skillCache: SettingsCache<AgentSkillsList>;
  mcpCache: SettingsCache<AgentMcpConfigView>;
  mcpEditor: McpEditor | null;
  setMcpEditor: (editor: McpEditor | null) => void;
  enqueueForTarget: <T>(task: () => Promise<T>) => Promise<T>;
  refresh: (force?: boolean) => Promise<void>;
}) {
  const [refreshActions, setRefreshActions] = useState<Record<string, "refresh" | "retry" | undefined>>({});
  const [updatingSkills, setUpdatingSkills] = useState<Set<string>>(() => new Set());
  const [savingTools, setSavingTools] = useState(false);
  const [pendingNarration, setPendingNarration] = useState<Record<string, { mode: AgentNarrationMode } | undefined>>({});
  const [pendingPlugins, setPendingPlugins] = useState<Record<string, { enabled: boolean } | undefined>>({});
  const [pendingMcpToggles, setPendingMcpToggles] = useState<Record<string, { enabled: boolean; count: number }>>({});
  const [removingMcpName, setRemovingMcpName] = useState<string | null>(null);
  const [removingMcp, setRemovingMcp] = useState(false);
  const skills = skillCache.entries[skillKey]?.value;
  const mcpConfig = mcpCache.entries[targetKey]?.value;
  const toolSettings = toolCache.entries[targetKey]?.value;
  const selectedMode = pendingNarration[targetKey]?.mode ?? toolSettings?.narrationMode;
  const narration = NARRATION_OPTIONS.find((option) => option.value === selectedMode);
  const entry = {
    tools: toolCache.entries[targetKey],
    plugins: toolCache.entries[targetKey],
    skills: skillCache.entries[skillKey],
    mcp: mcpCache.entries[targetKey],
  }[resourceType];
  const refreshKey = resourceType === "skills" ? skillKey : targetKey;
  const refreshAction = refreshActions[refreshKey];
  const scanningSkills = resourceType === "skills" && refreshAction === "refresh";
  const loading = !entry;
  const mcpConfigView = useMemo(
    () => parseMcpConfigText(mcpConfig?.text ?? EMPTY_MCP_CONFIG),
    [mcpConfig?.text],
  );
  const sortedMcpServers = useMemo(
    () => [...mcpConfigView.servers].sort((left, right) => left.name.localeCompare(right.name)),
    [mcpConfigView.servers],
  );
  const skillRoots = skills?.roots?.length ? skills.roots : skills?.root ? [skills.root] : [];
  const targets = useMemo(() => [
    { key: "local", label: runtime.cloud ? "官方云端环境" : "本机", ready: true },
    ...hosts.map((host) => ({ key: `remote:${host.id}`, label: host.label, ready: isHostReady(host) })),
  ], [hosts, runtime.cloud]);

  async function refreshResources(action: "refresh" | "retry"): Promise<void> {
    if (!activeControls || refreshAction) return;
    setRefreshActions((current) => ({ ...current, [refreshKey]: action }));
    try {
      if (action === "retry" || resourceType !== "skills") {
        await refresh(action === "refresh");
        return;
      }
      await skillCache.load(skillKey, async () => {
        const nextSkills = await activeControls.listSkills(skillProjectId);
        await activeControls.reloadResources();
        return nextSkills;
      }, true);
      toast.success(`${targetTitle} Skills 已重新扫描，新会话将使用最新资源。`);
    } catch (error) {
      toast.error("资源重新加载失败", { description: errorMessage(error) });
    } finally {
      setRefreshActions((current) => ({ ...current, [refreshKey]: undefined }));
    }
  }

  async function updateAgentPreamble(preamble: string) {
    if (!activeControls || !toolSettings || savingTools) return;
    setSavingTools(true);
    try {
      await activeControls.setAgentPreamble(preamble);
      toolCache.put(targetKey, { ...(toolCache.get(targetKey) ?? toolSettings), preamble });
      toast.success(`已保存${targetTitle}的 Agent 身份，下一轮对话生效。`);
    } catch (error) {
      toast.error("Agent 身份未保存", { description: errorMessage(error) });
    } finally {
      setSavingTools(false);
    }
  }

  async function updateNarrationMode(narrationMode: AgentNarrationMode) {
    if (!activeControls || !toolSettings || narrationMode === selectedMode) return;
    const change = { mode: narrationMode };
    setPendingNarration((current) => ({ ...current, [targetKey]: change }));
    try {
      await enqueueForTarget(() => activeControls.setNarrationMode(narrationMode));
      toolCache.put(targetKey, { ...(toolCache.get(targetKey) ?? toolSettings), narrationMode });
    } catch (error) {
      toast.error("过程表述设置未保存", { description: errorMessage(error) });
    } finally {
      // Earlier writes must not undo a newer selection, even when switching back to the same mode.
      setPendingNarration((current) => current[targetKey] === change ? { ...current, [targetKey]: undefined } : current);
    }
  }

  async function updateCodemodeEnabled(enabled: boolean) {
    if (!activeControls || !toolSettings || savingTools) return;
    setSavingTools(true);
    try {
      await activeControls.setCodemodeEnabled(enabled);
      toolCache.put(targetKey, { ...(toolCache.get(targetKey) ?? toolSettings), codemode: { enabled } });
      toast.success(`已为${targetTitle}的所有项目${enabled ? "开启" : "关闭"} Code Mode，下一轮对话生效。`);
    } catch (error) {
      toast.error("Code Mode 设置未保存", { description: errorMessage(error) });
    } finally {
      setSavingTools(false);
    }
  }

  async function updatePluginEnabled(pluginId: string, name: string, enabled: boolean) {
    if (!activeControls || !toolSettings) return;
    const key = `${targetKey}:${pluginId}`;
    const change = { enabled };
    setPendingPlugins((current) => ({ ...current, [key]: change }));
    try {
      await enqueueForTarget(() => activeControls.setPluginEnabled(pluginId, enabled));
      const current = toolCache.get(targetKey) ?? toolSettings;
      toolCache.put(targetKey, { ...current, plugins: { ...current.plugins, [pluginId]: enabled } });
    } catch (error) {
      toast.error(`${name} 设置未保存`, { description: errorMessage(error) });
    } finally {
      setPendingPlugins((current) => current[key] === change ? { ...current, [key]: undefined } : current);
    }
  }

  async function updateSkillEnabled(skillId: string, name: string, enabled: boolean): Promise<void> {
    const controls = activeControls;
    if (!controls) return;
    const operationTargetKey = targetKey;
    const operationTargetTitle = targetTitle;
    const operationProjectId = skillProjectId;
    const operationKey = `${operationTargetKey}:${skillId}`;
    setUpdatingSkills((current) => new Set(current).add(operationKey));
    try {
      await controls.setSkillEnabled(skillId, enabled, operationProjectId);
      const current = skillCache.get(skillKey);
      if (current) {
        skillCache.put(skillKey, {
          ...current,
          skills: current.skills.map((skill) => skill.id === skillId ? { ...skill, enabled } : skill),
        });
      }
      toast.success(`${operationTargetTitle} Skill「${name}」已${enabled ? "启用" : "停用"}，后续会话将使用更新后的资源。`);
    } catch (error) {
      toast.error("Skill 状态未更新", { description: errorMessage(error) });
    } finally {
      setUpdatingSkills((current) => {
        const next = new Set(current);
        next.delete(operationKey);
        return next;
      });
    }
  }

  async function persistMcpConfig(
    updateText: (currentText: string) => string,
    successMessage: string,
    failureMessage = "MCP 配置未保存",
  ): Promise<boolean> {
    const controls = activeControls;
    if (!controls || !mcpCache.get(targetKey)) return false;
    return enqueueForTarget(async () => {
      try {
        const currentConfig = mcpCache.get(targetKey);
        if (!currentConfig) throw new Error("MCP 配置尚未加载。");
        const text = updateText(currentConfig.text);
        await controls.saveMcpConfig(text);
        mcpCache.put(targetKey, { ...currentConfig, text });
        toast.success(successMessage);
        return true;
      } catch (error) {
        toast.error(failureMessage, { description: errorMessage(error) });
        return false;
      }
    });
  }

  async function saveMcpServer(value: McpServerEditorValue, originalName?: string): Promise<boolean> {
    const operation = originalName ? "已更新" : "已添加";
    return persistMcpConfig(
      (currentText) => updateMcpConfigText(currentText, value, originalName),
      `${targetTitle} MCP 服务器「${value.name.trim()}」${operation}，后续新会话将使用更新后的配置。`,
      "MCP 服务器未保存",
    );
  }

  async function toggleMcpServer(name: string, enabled: boolean): Promise<void> {
    const operationTargetKey = targetKey;
    const toggleKey = `${operationTargetKey}:${name}`;
    setPendingMcpToggles((current) => ({
      ...current,
      [toggleKey]: { enabled, count: (current[toggleKey]?.count ?? 0) + 1 },
    }));
    try {
      await persistMcpConfig(
        (currentText) => setMcpConfigServerEnabled(currentText, name, enabled),
        `${targetTitle} MCP 服务器「${name}」已${enabled ? "启用" : "停用"}，后续新会话将使用更新后的配置。`,
        "MCP 服务器状态未更新",
      );
    } finally {
      setPendingMcpToggles((current) => {
        const pendingToggle = current[toggleKey];
        if (!pendingToggle || pendingToggle.count <= 1) {
          const next = { ...current };
          delete next[toggleKey];
          return next;
        }
        return {
          ...current,
          [toggleKey]: { ...pendingToggle, count: pendingToggle.count - 1 },
        };
      });
    }
  }

  async function removeMcpServer(name: string): Promise<void> {
    setRemovingMcp(true);
    try {
      const saved = await persistMcpConfig(
        (currentText) => removeMcpConfigServer(currentText, name),
        `${targetTitle} MCP 服务器「${name}」已删除，后续新会话将使用更新后的配置。`,
        "MCP 服务器未删除",
      );
      if (saved) setRemovingMcpName(null);
    } catch (error) {
      toast.error("服务器未移除", { description: errorMessage(error) });
    } finally {
      setRemovingMcp(false);
    }
  }

  return (
    <section aria-label={`${RESOURCE_LABELS[resourceType].name}设置`} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <ScrollArea aria-label="资源配置主机" className="h-full min-h-0 w-52 shrink-0">
        <div className="p-2">
          <div className="px-3 pb-1.5 pt-2 text-xs font-medium text-muted-foreground">运行环境</div>
          <div className="space-y-0.5">
            {targets.map((target) => {
              const selected = target.key === targetKey;
              const isLocal = target.key === "local";
              return (
                <button
                  key={target.key}
                  type="button"
                  aria-current={selected ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${selected ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"}`}
                  disabled={mcpEditor !== null || savingTools}
                  onClick={() => onTargetChange(target.key)}
                >
                  {isLocal
                    ? <Monitor aria-hidden="true" className="size-4 shrink-0" />
                    : <Server aria-hidden="true" className="size-4 shrink-0" />}
                  <span className="min-w-0 flex-1 truncate">{target.label}</span>
                  {!target.ready ? <span className="text-[10px] text-muted-foreground">未连接</span> : null}
                </button>
              );
            })}
          </div>
        </div>
      </ScrollArea>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold leading-7">{targetTitle} · <ResourceLabel type={resourceType} /></h2>
          {resourceType === "mcp" && (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="刷新 MCP 服务器列表"
                aria-busy={refreshAction === "refresh"}
                disabled={!targetAvailable || loading || Boolean(refreshAction) || mcpEditor !== null}
                onClick={() => void refreshResources("refresh")}
              >
                <AnimatedRefreshIcon key={targetKey} refreshing={refreshAction === "refresh"} />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!targetAvailable || loading || mcpEditor !== null || !mcpConfig || Boolean(mcpConfigView.error)}
                onClick={() => setMcpEditor({ targetKey })}
              >
                <Plus aria-hidden="true" />
                添加服务器
              </Button>
            </div>
          )}
          {resourceType === "skills" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="重新扫描技能"
              aria-busy={refreshAction === "refresh"}
              disabled={!targetAvailable || loading || Boolean(refreshAction) || updatingSkills.size > 0}
              onClick={() => void refreshResources("refresh")}
            >
              <AnimatedRefreshIcon key={refreshKey} refreshing={refreshAction === "refresh"} />
            </Button>
          )}
        </div>

        {!targetAvailable && !hostsLoading && !mcpEditor ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
            连接并启动远程运行时后即可查看该主机的全局资源。
          </div>
        ) : loading ? (
          <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">正在读取资源</div>
        ) : !entry.value ? (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-busy={refreshAction === "retry"}
              disabled={Boolean(refreshAction)}
              onClick={() => void refreshResources("retry")}
            >
              <AnimatedRefreshIcon key={refreshKey} refreshing={refreshAction === "retry"} />
              重新加载
            </Button>
          </div>
        ) : resourceType === "tools" ? (
          <ScrollArea key={targetKey} className="min-h-0 flex-1">
            <div className="space-y-6 px-4 pb-4 sm:px-5 sm:pb-5">
              <CodeModeSetting
                targetTitle={targetTitle}
                enabled={toolSettings!.codemode.enabled}
                busy={savingTools || Boolean(refreshAction)}
                onChange={updateCodemodeEnabled}
              />
              {narration ? (
                <SegmentedSettingRow
                  title="过程表述"
                  description={narration.description}
                  options={NARRATION_OPTIONS}
                  value={narration.value}
                  onChange={updateNarrationMode}
                />
              ) : (
                <p className="text-xs text-muted-foreground">更新远程运行时后即可设置过程表述。</p>
              )}
              {toolSettings?.preamble ? (
                <AgentPreambleSetting
                  key={toolSettings.preamble}
                  settings={toolSettings}
                  busy={savingTools || Boolean(refreshAction)}
                  onSave={updateAgentPreamble}
                />
              ) : (
                <p className="text-xs text-muted-foreground">更新远程运行时后即可设置 Agent 身份。</p>
              )}
            </div>
          </ScrollArea>
        ) : resourceType === "plugins" ? (
          <ScrollArea key={targetKey} className="min-h-0 flex-1">
            <div className="space-y-6 px-4 pb-4 sm:px-5 sm:pb-5">
              {toolSettings?.plugins ? diagramPlugins.map(({ language, name, description }) => (
                <AgentSwitch
                  key={language}
                  name={name}
                  description={description}
                  checked={pendingPlugins[`${targetKey}:${language}`]?.enabled ?? toolSettings.plugins?.[language] ?? true}
                  onCheckedChange={(enabled) => void updatePluginEnabled(language, name, enabled)}
                />
              )) : (
                <p className="text-xs text-muted-foreground">更新远程运行时后即可设置图表插件。</p>
              )}
            </div>
          </ScrollArea>
        ) : resourceType === "skills" ? (
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-3 px-4 pb-4 sm:px-5 sm:pb-5">
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-foreground">Skills 加载目录</p>
                {skillRoots.length ? (
                  skillRoots.map((root) => (
                    <p key={root} className="break-all font-mono text-[10px] leading-4 text-muted-foreground">{root}</p>
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground">当前环境没有可用的 Skills 目录。</p>
                )}
              </div>
              {skills?.skills.length ? skills.skills.map((skill) => (
                <article key={`${skill.filePath}:${skill.name}`} className="corner-squircle rounded-xl border border-border/70 bg-card px-3 py-2.5">
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                      <h3 className="min-w-0 break-words text-sm font-medium">{skill.name}</h3>
                      <span className="inline-flex shrink-0 items-center rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] font-medium leading-4 text-muted-foreground">
                        {SKILL_SOURCE_LABELS[skill.source]}
                      </span>
                    </div>
                    {skill.source !== "project" ? (
                      <div className="flex shrink-0 items-center gap-2">
                        <Switch
                          size="sm"
                          checked={skill.enabled}
                          disabled={scanningSkills || updatingSkills.has(`${targetKey}:${skill.id}`)}
                          aria-label={`${skill.enabled ? "停用" : "启用"} ${skill.name}`}
                          className="data-disabled:cursor-default"
                          onCheckedChange={(enabled) => void updateSkillEnabled(skill.id, skill.name, enabled)}
                        />
                      </div>
                    ) : null}
                  </div>
                  <SkillDescription text={skill.description} />
                  <p className="mt-1 break-all font-mono text-[10px] text-muted-foreground">{skill.filePath}</p>
                </article>
              )) : (
                <div className="rounded-xl border border-dashed border-border/70 px-4 py-8 text-center text-sm text-muted-foreground">
                  目录中还没有可发现的 Skill。将包含 SKILL.md 的技能目录放入上方路径。
                </div>
              )}
              {skills?.diagnostics.length ? (
                <div className="space-y-1 rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
                  {skills.diagnostics.map((diagnostic) => <p key={diagnostic}>{diagnostic}</p>)}
                </div>
              ) : null}
            </div>
          </ScrollArea>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {mcpEditor !== null ? (
              <McpServerEditor
                key={mcpEditor.serverName ? `edit:${mcpEditor.serverName}` : "new"}
                configText={mcpConfig?.text ?? EMPTY_MCP_CONFIG}
                serverName={mcpEditor.serverName}
                targetAvailable={targetAvailable}
                onCancel={() => setMcpEditor(null)}
                onSave={saveMcpServer}
              />
            ) : (
              <ScrollArea className="h-full min-h-0 min-w-0 flex-1">
                <div className="space-y-4 px-4 pb-4 sm:px-5 sm:pb-5">
                  {toolSettings?.codemode.enabled === false && sortedMcpServers.some((server) => server.enabled && server.exposure === "codemode") && (
                    <p className="text-xs leading-5 text-muted-foreground">
                      「仅脚本」工具已暂停。可在「AI 能力 → 智能体」中开启 Code Mode，或将服务器改为「按需激活」。
                    </p>
                  )}
                  {mcpConfig ? (
                    <div className="min-w-0 space-y-1">
                      <p className="text-xs font-medium text-foreground">MCP 配置文件路径</p>
                      <p className="break-all font-mono text-[10px] leading-4 text-muted-foreground">
                        {mcpConfig.globalPath}
                      </p>
                    </div>
                  ) : null}
                  {mcpConfigView.error ? (
                    <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                      MCP 服务器配置无法解析。{` ${mcpConfigView.error}`}
                    </p>
                  ) : (
                    <>
                      {mcpConfig?.error ? (
                        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                          MCP 服务器配置存在问题。{` ${mcpConfig.error}`}
                        </p>
                      ) : null}
                      {sortedMcpServers.length > 0 ? (
                        <div className="space-y-2">
                          {sortedMcpServers.map((server) => {
                            const transportSummary = server.url
                              ?? [server.command, ...server.args].filter(Boolean).join(" ");
                            const toggleKey = `${targetKey}:${server.name}`;
                            const pendingToggle = pendingMcpToggles[toggleKey];
                            const enabled = pendingToggle?.enabled ?? server.enabled;
                            return (
                              <article
                                key={server.name}
                                className="corner-squircle rounded-xl border border-border/70 bg-card p-3"
                              >
                                <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
                                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                                    <h4 className={`min-w-0 break-words text-sm font-medium ${server.enabled ? "" : "text-muted-foreground"}`}>
                                      {server.name}
                                    </h4>
                                    <span className="inline-flex shrink-0 items-center rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] font-medium leading-4 text-muted-foreground">
                                      {MCP_SOURCE_LABELS[server.source]}
                                    </span>
                                    <span className="inline-flex shrink-0 items-center rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] leading-4 text-muted-foreground">
                                      {MCP_EXPOSURE_LABELS[server.exposure as McpExposure] ?? server.exposure}
                                    </span>
                                    <span className="inline-flex shrink-0 items-center rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] leading-4 text-muted-foreground">
                                      {server.url ? "远程 URL" : "本地命令"}
                                    </span>
                                  </div>
                                  <div className="ml-auto flex shrink-0 items-center gap-2">
                                    <Switch
                                      size="sm"
                                      checked={enabled}
                                      aria-label={`${enabled ? "停用" : "启用"} ${server.name}`}
                                      onCheckedChange={(enabled) => void toggleMcpServer(server.name, enabled)}
                                    />
                                    <SettingsItemActions
                                      itemName={server.name}
                                      editLabel="编辑"
                                      removeLabel="删除"
                                      onEdit={() => setMcpEditor({ targetKey, serverName: server.name })}
                                      onRemove={() => setRemovingMcpName(server.name)}
                                    />
                                  </div>
                                </div>
                                <p
                                  className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
                                  title={transportSummary}
                                >
                                  {transportSummary || "配置不完整"}
                                </p>
                                {server.description ? (
                                  <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                                    {server.description}
                                  </p>
                                ) : null}
                              </article>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-border/70 px-4 py-8 text-center text-sm text-muted-foreground">
                          还没有全局 MCP 服务器。添加服务器后可在此管理连接配置。
                        </div>
                      )}
                    </>
                  )}
                </div>
              </ScrollArea>
            )}
            <SettingsRemovalDialog
              open={removingMcpName !== null}
              busy={removingMcp}
              title="删除 MCP 服务器？"
              description={`将从“${targetTitle}”的全局 MCP 配置中删除“${removingMcpName ?? ""}”。此操作不可撤销。`}
              action={<><Trash2 aria-hidden="true" />删除服务器</>}
              onCancel={() => setRemovingMcpName(null)}
              onConfirm={() => {
                if (removingMcpName !== null) void removeMcpServer(removingMcpName);
              }}
            />
          </div>
        )}
      </div>
    </section>
  );
});
