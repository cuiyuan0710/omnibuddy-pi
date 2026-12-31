import { randomUUID } from "node:crypto";
import { AgentRuntime } from "@omnibuddy/agent-runtime";
import { openTurnChangeStore } from "@omnibuddy/turn-changes";
import {
  PiAgentRunner, PiModelSettings, PiRunTranscript,
  listGlobalSkills, readGlobalMcpConfig, readToolSettings, saveGlobalMcpConfig, setAgentPreamble,
  setCodemodeEnabled, setGlobalSkillEnabled, setNarrationMode, setPluginEnabled,
} from "@omnibuddy/agent-pi";
import {
  isAgentThinkingLevel, parseTurnPrompt, parsePromptQueueAction, type AgentModelSelection, type AgentRunHandle, type CloudApi, type CloudEvent, type ConversationEvent,
  type ConversationRun,
} from "@omnibuddy/contracts";
import { openCatalog } from "./catalog.ts";
import { cloudModelSettings } from "./model-settings.ts";

function validateModel(model: AgentModelSelection) {
  if (!model || typeof model.providerId !== "string" || typeof model.modelId !== "string"
    || !isAgentThinkingLevel(model.thinkingLevel)) throw new Error("模型设置无效。");
}

function sameSelection(a: AgentModelSelection | undefined, b: AgentModelSelection) {
  return a?.providerId === b.providerId && a.modelId === b.modelId && a.thinkingLevel === b.thinkingLevel;
}

export async function createAgent(agentDir: string, workspace: string, publish: (message: CloudEvent) => void) {
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const catalog = await openCatalog(agentDir, workspace, publish);
  const changes = openTurnChangeStore(agentDir);
  const pi = new PiAgentRunner((_, cwd) => ({ cwd, agentDir, persistEmptySessions: true }), catalog.attachments.prepare, changes);
  const runtime = new AgentRuntime(pi);
  const models = cloudModelSettings(new PiModelSettings(agentDir), async (providerId) => {
    await pi.invalidateModelSettings();
    publish({ type: "models", providerId });
  });
  const active = new Map<string, PiRunTranscript>();
  const pending = new Set<string>();
  const running = new Map<string, { completion: Promise<void>; updateQueue: AgentRunHandle["updateQueue"] }>();
  const stopping = new Map<string, Promise<void>>();
  let upgradeUntil = 0;
  let writes = 0;
  function send(run: ConversationRun, event: ConversationEvent) {
    run.sequence = (run.sequence ?? 0) + 1;
    publish({ type: "conversation", event: { ...event, sequence: run.sequence } });
  }

  async function inspectSession(id: string, cwd: string) {
    const projectId = await catalog.sessionProject(id, cwd);
    const session = await pi.inspectSession(id, cwd);
    return { projectId, ...session };
  }

  async function requireAvailable(model: AgentModelSelection) {
    const available = await pi.listModels(workspace);
    if (!available.some((option) => option.providerId === model.providerId && option.modelId === model.modelId)) {
      throw new Error("当前模型已停用或不可用，请重新选择模型。");
    }
  }
  const skillOptions = async (id?: string) => ({ cwd: id == null ? undefined : await catalog.projectPath(id) });
  const reloadResources = async () => {
    await pi.invalidateResources();
    publish({ type: "resources" });
  };

  const resources: CloudApi["resources"] = {
    async readToolSettings() { return readToolSettings(agentDir); },
    async setNarrationMode(mode) {
      setNarrationMode(agentDir, mode);
      publish({ type: "resources" });
    },
    async setAgentPreamble(text) {
      setAgentPreamble(agentDir, text);
      await reloadResources();
    },
    async setCodemodeEnabled(enabled) {
      setCodemodeEnabled(agentDir, enabled);
      await reloadResources();
    },
    async setPluginEnabled(id, enabled) {
      setPluginEnabled(agentDir, id, enabled);
      await reloadResources();
    },
    async listSkills(id) { return listGlobalSkills(agentDir, await skillOptions(id)); },
    async setSkillEnabled(skillId, enabled, id) {
      setGlobalSkillEnabled(agentDir, skillId, enabled, await skillOptions(id));
      await reloadResources();
    },
    async readMcpConfig() { return readGlobalMcpConfig(agentDir); },
    async saveMcpConfig(text) {
      if (typeof text !== "string" || Buffer.byteLength(text) > 1024 * 1024) throw new Error("MCP 配置不能超过 1 MB。");
      saveGlobalMcpConfig(agentDir, text);
      await reloadResources();
    },
    reloadResources,
  };

  const conversations: CloudApi["conversations"] = {
    async list(id) { return catalog.list(id); },
    create: (id, _host, _cwd, reservation) => catalog.attachments.create(reservation, (sessionId) => catalog.create(id, sessionId)),
    async fork(id, cwd, point) {
      if (pending.has(id) || active.has(id)) throw new Error("请等待当前任务结束后再新建对话。");
      pending.add(id);
      try {
        const projectId = await catalog.sessionProject(id, cwd);
        const result = await pi.forkSession(id, cwd, point, {
          attachments: catalog.attachments,
          dailyRoot: projectId ? undefined : catalog.dailyRoot,
          list: () => catalog.list(projectId),
        });
        publish({ type: "sessions", projectId });
        return result;
      } finally {
        pending.delete(id);
      }
    },
    async update(id, cwd, changes) {
      const { projectId } = await inspectSession(id, cwd);
      catalog.conversations.update(id, cwd, changes);
      publish({ type: "sessions", projectId });
    },
    async remove(id, cwd) {
      if (pending.has(id) || active.has(id)) throw new Error("正在运行的对话不能删除。");
      pending.add(id);
      try {
        const { projectId } = await inspectSession(id, cwd);
        await pi.removeSession(id, cwd);
        catalog.attachments.remove(id, cwd);
        catalog.conversations.remove(id, cwd);
        publish({ type: "sessions", projectId, removedId: id });
      } finally {
        pending.delete(id);
      }
    },
    async history(id, cwd) {
      const session = await inspectSession(id, cwd);
      const runs = await session.history();
      return active.get(id)?.mergeHistory(runs) ?? runs;
    },
    async readChanges(id, cwd, runId, toolId) {
      await inspectSession(id, cwd);
      return changes.read(id, cwd, runId, toolId);
    },
    async previewChanges(id, cwd, runId, action) {
      await inspectSession(id, cwd);
      return changes.preview(id, cwd, runId, action);
    },
    async applyChanges(id, cwd, runId, action) {
      if (pending.has(id) || active.has(id)) throw new Error("请等待当前任务结束。");
      pending.add(id);
      try {
        await inspectSession(id, cwd);
        const state = await changes.apply(id, cwd, runId, action);
        publish({ type: "conversation", event: { type: "change_state", sessionId: id, runId, state } });
        return state;
      } finally {
        pending.delete(id);
      }
    },
    listModels: () => pi.listModels(workspace),
    async getModelSettings(id, cwd) {
      const session = await inspectSession(id, cwd);
      return session.selection() ?? pi.getModelSettings(id, cwd);
    },
    async setModelSettings(id, cwd, settings) {
      validateModel(settings);
      if (pending.has(id) || active.has(id)) throw new Error("请在本轮对话结束后更换模型。");
      pending.add(id);
      try {
        await inspectSession(id, cwd);
        await requireAvailable(settings);
        await pi.setModelSettings(id, cwd, settings);
        publish({ type: "models", sessionId: id });
      } finally {
        pending.delete(id);
      }
    },
    async getContextUsage(id, cwd) {
      const session = await inspectSession(id, cwd);
      // Opening an empty AgentSession writes Pi defaults over pre-prompt settings.
      if (!session.hasMessages()) return null;
      return pi.getContextUsage(id, cwd);
    },
    async compact(id, cwd, instructions) {
      if (pending.has(id) || active.has(id)) throw new Error("当前对话正在处理其他任务，请稍后再压缩。");
      pending.add(id);
      try {
        const session = await inspectSession(id, cwd);
        if (!session.hasMessages()) return { skipped: "empty" };
        const selected = session.selection() ?? await pi.getModelSettings(id, cwd);
        if (!selected) throw new Error("请先配置云端模型。");
        await requireAvailable(selected);
        const result = await pi.compact(id, cwd, instructions, () => {
          publish({ type: "conversation", event: { type: "manual_compaction_start", sessionId: id } });
        });
        if ("skipped" in result) return result;
        publish({ type: "conversation", event: { type: "context_changed", sessionId: id, manualCompaction: result } });
        return result;
      } finally {
        pending.delete(id);
      }
    },
    async startTurn(input) {
      const { sessionId, cwd, model, requestId = randomUUID() } = input;
      if (input.hostId != null) throw new Error("云端环境不接受 SSH 主机。");
      const message = parseTurnPrompt(input.prompt, input.attachments, input.edit);
      if (model !== undefined) validateModel(model);
      if (pending.has(sessionId) || active.has(sessionId)) throw new Error("当前会话正在处理其他请求，请稍后再发送。");
      pending.add(sessionId);
      try {
        const session = await inspectSession(sessionId, cwd);
        const saved = session.selection();
        const selected = model ?? saved ?? await pi.getModelSettings(sessionId, cwd);
        if (!selected) throw new Error("请先配置云端模型。");
        await requireAvailable(selected);
        const current = model || saved ? await pi.getModelSettings(sessionId, cwd) : selected;
        // A newly selected model can match Pi's fallback while the branch still names a removed model.
        const changeModel = !sameSelection(current, selected) || (saved && !sameSelection(saved, selected));
        // Pi may emit a message before startTurn resolves. Publish the initial run exactly once.
        function begin(runId: string) {
          const projection = new PiRunTranscript(runId, message);
          projection.run.requestId = requestId;
          active.set(sessionId, projection);
          send(projection.run, { type: "run", sessionId, runId, run: projection.run });
          return projection;
        }
        const handle = await runtime.startTurn({
          sessionId, cwd, ...message, model: changeModel ? selected : undefined, requestId,
        }, ({ runId, payload }) => {
          const projection = active.get(sessionId) ?? begin(runId);
          const type = projection.accept(payload);
          const { run } = projection;
          if (type === "step") {
            const index = run.steps.length - 1;
            send(run, { type, sessionId, runId, index, step: run.steps[index] });
          } else if (type === "queue") {
            send(run, { type, sessionId, runId, queue: run.queue ?? [] });
          } else if (type === "run") {
            send(run, { type, sessionId, runId, run });
            queueMicrotask(() => publish({ type: "sessions", projectId: session.projectId }));
          } else if (type === "context_changed") send(run, {
            type, sessionId, runId, compactions: run.compactions, compactionError: projection.compactionError,
          });
        });
        const { runId } = handle;
        const transcript = active.get(sessionId) ?? begin(runId);
        // The host owns completion. Neither HTTP disconnects nor WebSocket closes abort a turn.
        const completion = handle.completion.catch(() => "failed" as const).then((status) => {
          active.delete(sessionId);
          running.delete(runId);
          const undelivered = transcript.run.queue;
          send(transcript.run, { type: "run", sessionId, runId, run: transcript.finish(status), undelivered });
          publish({ type: "sessions", projectId: session.projectId });
        });
        running.set(runId, { completion, updateQueue: handle.updateQueue });
        if (!saved || model || changeModel) publish({ type: "models", sessionId });
        return { runId };
      } finally {
        pending.delete(sessionId);
      }
    },
    async updateQueue(runId, action) {
      const run = running.get(runId);
      if (!run || stopping.has(runId)) throw new Error("当前任务已结束或正在停止。");
      await run.updateQueue(parsePromptQueueAction(action));
    },
    async abort(id) {
      if (!running.has(id)) return;
      const request = stopping.get(id);
      if (request) return request;
      const cancel = runtime.abort(id).finally(() => stopping.delete(id));
      stopping.set(id, cancel);
      await cancel;
    },
  };

  const api: CloudApi = { attachments: catalog.attachments.controls, projects: catalog.projects, files: catalog.files, conversations, models, resources };
  return {
    api,
    async write(path: string, args: unknown[], requestId: string | undefined, invoke: () => Promise<unknown>) {
      if (Date.now() < upgradeUntil) throw new Error("云端环境正在升级，请稍后重试。");
      writes++;
      try {
        return requestId === undefined ? await invoke() : await catalog.executeWrite(path, { requestId, args }, invoke);
      } finally {
        writes--;
      }
    },
    prepareUpgrade() {
      if (writes || pending.size || active.size || running.size) return false;
      // The manager may exit before Docker stops this process. Do not leave it locked.
      upgradeUntil = Date.now() + 120000;
      return true;
    },
    snapshot: () => Array.from(active, ([sessionId, transcript]) => ({ sessionId, run: transcript.run })),
    async dispose() {
      await Promise.allSettled([...running.keys()].map((id) => runtime.abort(id)));
      await Promise.allSettled([...running.values()].map((run) => run.completion));
      await pi.dispose();
      catalog.close();
    },
  };
}
