#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, stat, unlink } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { format } from "node:util";

// Keep the runtime version available without starting a Pi session.  The
// desktop client uses this lightweight command to distinguish a preinstalled
// worker from a container that still needs the OmniBuddy runtime.
const workerVersion = process.env.OMNIBUDDY_WORKER_VERSION ?? "0.2.33";
if (process.argv.includes("--version")) {
  process.stdout.write(`${JSON.stringify({
    name: "omnibuddy-remote-worker",
    version: workerVersion,
    protocolVersion: 14,
    node: process.versions.node,
  })}\n`);
  process.exit(0);
}

const { createAgentSession, SessionManager } = await import("@earendil-works/pi-coding-agent");
const { getSupportedThinkingLevels } = await import("@earendil-works/pi-ai");
const { PiModelSettings, createAgentModelRuntime } = await import("./model-settings.mjs");
const workspaceRoot = await realpath(process.env.OMNIBUDDY_WORKSPACE_ROOT ?? "/workspaces");
const agentDir = resolve(process.env.OMNIBUDDY_AGENT_DIR ?? "/var/lib/omnibuddy/agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
await mkdir(agentDir, { recursive: true });
const { openAttachmentStore } = await import("./attachments.ts");
const { ATTACHMENT_METHODS, attachmentPolicy, parseTurnPrompt, parsePromptQueueAction } = await import("./prompt.ts");
const { compactPiSession, getPiContextUsage, manualCompactionPrepared, piPromptTitle, readPiRuns, startPiPrompt, trackedFileTools } = await import("./transcript.ts");
const { getPiSessionDirectory, listPiSessions } = await import("./session-files.ts");
const { forkPiSession } = await import("./session-fork.ts");
const { openTurnChangeStore, readGitReview } = await import("./turn-changes/index.ts");
const resourceSettings = await import("./resources.mjs");
const { workspaceFiles } = await import("./workspace-files.ts");
const { openProjectStore } = await import("./project-store.ts");
const projects = openProjectStore(agentDir, "ssh");
const changes = openTurnChangeStore(agentDir);

// stdout is the machine-readable SSH protocol; keep library diagnostics on stderr.
for (const method of ["log", "info", "debug", "warn", "error"]) {
  console[method] = (...args) => process.stderr.write(`${format(...args)}\n`);
}

const sessions = new Map();
const pendingSessions = new Map();
const created = new Map();
const attachments = openAttachmentStore(projects.db, resolve(agentDir, "..", "attachments"), attachmentPolicy, async ({ sessionId, cwd }) => {
  const project = await resolveWorkspace(cwd);
  if (project !== cwd || (created.get(sessionId) !== cwd && !SessionManager.findById(cwd, sessionId, sessionDirectory(cwd)))) {
    throw new Error("会话不存在或与工作目录不匹配。");
  }
});
const activeRuns = new Map();
const activeBySession = new Map();
const staleSessions = new Set();
const deletingSessions = new Set();
const fileWatches = new Map();
const fileSearches = new Map();
let sequence = 0;
const disposePiSession = async (session) => {
  try {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  } catch {
    // A failed extension shutdown must not prevent SDK disposal.
  } finally {
    session.dispose();
  }
};

const invalidateResourceSessions = async () => {
  await Promise.allSettled([...pendingSessions.values()].map(({ promise }) => promise));
  const sessionsToDispose = [];
  for (const [sessionId, { session }] of sessions) {
    if (activeBySession.has(sessionId)) staleSessions.add(sessionId);
    else {
      sessions.delete(sessionId);
      sessionsToDispose.push(session);
    }
  }
  await Promise.all(sessionsToDispose.map(disposePiSession));
};
const modelSettings = new PiModelSettings(agentDir, invalidateResourceSessions);

function writeLine(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function listWorkspaces() {
  const entries = await readdir(workspaceRoot, { withFileTypes: true });
  const names = new Map(projects.list().map(({ path, name }) => [path, name]));
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const path = resolve(workspaceRoot, entry.name);
      // Folders placed on the host directly have no catalog entry.
      return { name: names.get(path) ?? entry.name, path };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

function createWorkspace(value) {
  const { name, path } = projects.openWorkspace(workspaceRoot, value);
  return { name, path };
}

async function createConfiguredSession(projectCwd, sessionManager, hasExistingSession) {
  const resources = await resourceSettings.createOmniResourceLoader({
    cwd: projectCwd,
    agentDir,
    resourcesDir: agentDir,
    onManualCompactionPrepared: () => manualCompactionPrepared(sessionManager),
  });
  return createAgentSession({
    cwd: projectCwd,
    agentDir,
    sessionManager,
    ...resources,
    customTools: trackedFileTools(sessionManager),
    modelRuntime: await createAgentModelRuntime(agentDir, { includeDisabled: hasExistingSession }),
  });
}

async function listModels(cwd) {
  const projectCwd = await resolveWorkspace(cwd);
  const runtime = await createAgentModelRuntime(agentDir);
  const providerNames = new Map(runtime.getProviders().map((provider) => [provider.id, provider.name || provider.id]));
  return runtime.getAvailableSnapshot().map((model) => ({
    providerId: model.provider,
    providerName: providerNames.get(model.provider) ?? model.provider,
    modelId: model.id,
    name: model.name,
    imageInput: model.input.includes("image"),
    supportedThinkingLevels: getSupportedThinkingLevels(model),
  }));
}

async function getModelSettings(cwd, sessionId) {
  const session = await openSession(cwd, sessionId);
  return session.model ? {
    providerId: session.model.provider,
    modelId: session.model.id,
    thinkingLevel: session.thinkingLevel,
  } : undefined;
}

async function setModelSettings(cwd, sessionId, settings) {
  if (activeBySession.get(sessionId) === "compact") throw new Error("请在上下文压缩完成后更换模型。");
  const session = await openSession(cwd, sessionId);
  const runtime = await createAgentModelRuntime(agentDir);
  const model = runtime.getModel(settings?.providerId, settings?.modelId);
  if (!model) throw new Error("所选模型不可用，请检查模型配置和登录状态。");
  await session.setModel(model);
  session.setThinkingLevel(settings.thinkingLevel);
}

async function getContextUsage(cwd, sessionId) {
  return getPiContextUsage(await openSession(cwd, sessionId));
}

async function compactSession({ id, cwd, sessionId, instructions }) {
  if (activeBySession.has(sessionId)) throw new Error("当前对话正在处理其他任务，请稍后再压缩。");
  activeBySession.set(sessionId, "compact");
  try {
    return await compactPiSession(await openSession(cwd, sessionId), instructions, () => {
      writeLine({ type: "manual_compaction_start", id, sessionId });
    });
  } finally {
    await releaseSession(sessionId, "compact");
  }
}

function isWithinRoot(path) {
  const pathFromRoot = relative(workspaceRoot, path);
  return pathFromRoot === "" || (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot));
}

// Only create-workspace allocates project directories. Session requests use the returned path.
async function resolveWorkspace(cwd) {
  if (typeof cwd !== "string" || cwd.trim() === "") {
    throw new Error("A workspace directory is required.");
  }
  const candidate = isAbsolute(cwd) ? resolve(cwd) : resolve(workspaceRoot, cwd);
  if (!isWithinRoot(candidate)) throw new Error("Workspace must be inside /workspaces.");
  const actual = await realpath(candidate);
  if (actual !== candidate || actual === workspaceRoot || !(await stat(actual)).isDirectory()) {
    throw new Error("Choose an existing project folder inside /workspaces.");
  }
  return actual;
}

async function projectFiles(cwd) {
  const root = await resolveWorkspace(cwd);
  // Only the exact registered directory is a valid root, including after a rename.
  if (root !== cwd || dirname(root) !== workspaceRoot) throw new Error("Invalid project directory.");
  return workspaceFiles(root);
}

function sessionDirectory(cwd) {
  return getPiSessionDirectory({ agentDir, cwd });
}

function toSummary(info) {
  return projects.conversations.apply({
    id: info.id,
    cwd: info.cwd,
    title: info.name || piPromptTitle(info.firstMessage) || "新对话",
    createdAt: info.created.getTime(),
    modifiedAt: info.modified.getTime(),
  });
}

function listSessionInfos(cwd) {
  return listPiSessions({ agentDir, cwd });
}

async function listSessions(cwd) {
  const projectCwd = await resolveWorkspace(cwd);
  return (await listSessionInfos(projectCwd)).map(toSummary);
}

async function forkSession({ cwd, sessionId, point }) {
  const projectCwd = await resolveWorkspace(cwd);
  if (typeof sessionId !== "string" || !sessionId) throw new Error("会话 ID 无效。");
  if (deletingSessions.has(sessionId) || activeBySession.has(sessionId)) throw new Error("请等待当前任务结束后再新建对话。");
  activeBySession.set(sessionId, "fork");
  try {
    return await forkPiSession({ agentDir, cwd: projectCwd }, sessionId, point, {
      attachments, list: () => listSessions(projectCwd),
    });
  } finally {
    await releaseSession(sessionId, "fork");
  }
}

async function sessionHistory(cwd, sessionId, format) {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("A session ID is required.");
  const projectCwd = await resolveWorkspace(cwd);
  const directory = sessionDirectory(projectCwd);
  const info = (await listSessionInfos(projectCwd)).find((item) => item.id === sessionId);
  if (!info) return [];
  const manager = SessionManager.open(info.path, directory, projectCwd);
  if (format === "runs") return readPiRuns(manager.getBranch(), await changes.list(sessionId, projectCwd));
  return manager.getBranch().flatMap((entry) => {
    if (entry.type !== "message") return [];
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant") return [];
    const content = entry.message.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.filter((part) => part && typeof part === "object" && part.type === "text" && typeof part.text === "string").map((part) => part.text).join("")
        : "";
    if (!text) return [];
    return [{ id: entry.id, role, text }];
  });
}

async function updateSession(cwd, sessionId, changes) {
  const projectCwd = await resolveWorkspace(cwd);
  if (typeof sessionId !== "string" || !sessionId ||
    !SessionManager.findById(projectCwd, sessionId, sessionDirectory(projectCwd))) {
    throw new Error("会话不存在或与工作目录不匹配。");
  }
  projects.conversations.update(sessionId, projectCwd, changes);
}

async function deleteSession(cwd, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("A session ID is required.");
  if (activeBySession.has(sessionId)) throw new Error("A running session cannot be deleted.");
  if (deletingSessions.has(sessionId)) throw new Error("The session is already being deleted.");
  deletingSessions.add(sessionId);
  try {
    const projectCwd = await resolveWorkspace(cwd);
    const pending = pendingSessions.get(sessionId);
    if (pending) await pending.promise.catch(() => undefined);
    const cached = sessions.get(sessionId);
    if (cached && cached.cwd !== projectCwd) throw new Error("Session does not belong to this project.");
    if (activeBySession.has(sessionId)) throw new Error("A running session cannot be deleted.");
    const infos = await SessionManager.list(projectCwd, sessionDirectory(projectCwd));
    sessions.delete(sessionId);
    if (cached) await disposePiSession(cached.session);
    await Promise.all(infos.filter((info) => info.id === sessionId).map((info) => unlink(info.path)));
    await changes.remove(sessionId, projectCwd);
    created.delete(sessionId);
    attachments.remove(sessionId, projectCwd);
    projects.conversations.remove(sessionId, projectCwd);
  } finally {
    deletingSessions.delete(sessionId);
  }
}

async function createSession(cwd, sessionId) {
  const projectCwd = await resolveWorkspace(cwd);
  const directory = sessionDirectory(projectCwd);
  await mkdir(directory, { recursive: true });
  const manager = SessionManager.create(projectCwd, directory, { id: sessionId });
  created.set(sessionId, projectCwd);
  manager.appendSessionInfo("新对话");
  // Pi creates the JSONL file lazily, after the first user or assistant message.
  // Reserve and return the session ID so the first prompt can create that same session.
  const now = new Date();
  return {
    id: manager.getSessionId(),
    cwd: manager.getCwd(),
    title: manager.getSessionName() || "新对话",
    createdAt: now.getTime(),
    modifiedAt: now.getTime(),
  };
}

async function openSession(cwd, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("A session ID is required.");
  if (deletingSessions.has(sessionId)) throw new Error("The session is being deleted.");

  const pending = pendingSessions.get(sessionId);
  if (pending) {
    const projectCwd = await resolveWorkspace(cwd);
    const session = await pending.promise;
    if (sessions.get(sessionId)?.cwd !== projectCwd) throw new Error("Session does not belong to this project.");
    return session;
  }

  const promise = (async () => {
    const projectCwd = await resolveWorkspace(cwd);
    const cached = sessions.get(sessionId);
    if (cached) {
      if (cached.cwd !== projectCwd) throw new Error("Session does not belong to this project.");
      return cached.session;
    }
    return initializeSession(projectCwd, sessionId);
  })();
  const initialization = { promise };
  pendingSessions.set(sessionId, initialization);
  try {
    return await promise;
  } finally {
    if (pendingSessions.get(sessionId) === initialization) pendingSessions.delete(sessionId);
  }
}

async function initializeSession(projectCwd, sessionId) {
  const directory = sessionDirectory(projectCwd);
  const info = (await listSessionInfos(projectCwd)).find((item) => item.id === sessionId);
  const sessionManager = info
    ? SessionManager.open(info.path, directory, projectCwd)
    : SessionManager.create(projectCwd, directory, { id: sessionId });
  const { session } = await createConfiguredSession(projectCwd, sessionManager, Boolean(info));
  sessions.set(sessionId, { cwd: projectCwd, session });
  return session;
}

async function startPrompt(request) {
  const message = parseTurnPrompt(request.prompt, request.attachments, request.edit);
  if (deletingSessions.has(request.sessionId)) throw new Error("The session is being deleted.");
  if (activeBySession.has(request.sessionId)) throw new Error("This session already has a running turn.");
  const runId = randomUUID();
  activeBySession.set(request.sessionId, runId);
  let session, prepared;
  try {
    session = await openSession(request.cwd, request.sessionId);
    if (request.model) await setModelSettings(request.cwd, request.sessionId, request.model);
    if (message.attachments?.length) {
      prepared = await attachments.prepare({ sessionId: request.sessionId, cwd: request.cwd, ...message }, !!session.model?.input.includes("image"));
    }
  } catch (error) {
    await releaseSession(request.sessionId, runId);
    throw error;
  }
  const run = { id: request.id, runId, sessionId: request.sessionId, aborted: false };
  activeRuns.set(runId, run);
  function onEvent(event) {
    // Desktop already has the attachments. Pi's aggregate events can include the same images again.
    if (event.type === "agent_end" || event.type === "agent_settled" || event.type === "entry_appended") return;
    if (event.message?.role === "user" && Array.isArray(event.message.content)) {
      const content = event.message.content.filter((part) => part.type === "text");
      event = { ...event, message: { ...event.message, content } };
    }
    writeLine({
      type: "event",
      id: request.id,
      runId,
      sessionId: request.sessionId,
      sequence: ++sequence,
      payload: event,
    });
  }
  let pending;
  try {
    pending = await startPiPrompt(session, { ...message, requestId: request.id }, runId, () => run.aborted, onEvent, prepared, changes,
      (input) => attachments.prepare({ sessionId: request.sessionId, cwd: request.cwd, ...input }, !!session.model?.input.includes("image")));
    run.updateQueue = pending.updateQueue;
  } catch (error) {
    activeRuns.delete(runId);
    await releaseSession(request.sessionId, runId);
    throw error;
  }
  writeLine({ type: "response", id: request.id, ok: true, result: { accepted: true, runId } });
  void pending.completion.then(
    (status) => finishPrompt(run, true, status),
    (error) => finishPrompt(run, false, "failed", error),
  );
}

async function releaseSession(sessionId, operation) {
  if (activeBySession.get(sessionId) !== operation) return;
  activeBySession.delete(sessionId);
  if (staleSessions.delete(sessionId)) {
    const staleSession = sessions.get(sessionId)?.session;
    sessions.delete(sessionId);
    if (staleSession) await disposePiSession(staleSession);
  }
}

async function finishPrompt(run, ok, status, error) {
  activeRuns.delete(run.runId);
  const cwd = created.get(run.sessionId);
  if (cwd && SessionManager.findById(cwd, run.sessionId, sessionDirectory(cwd))) created.delete(run.sessionId);
  await releaseSession(run.sessionId, run.runId);
  writeLine({
    type: "response",
    id: run.id,
    ok,
    runId: run.runId,
    result: { status },
    ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
  });
}

async function handleRequest(request) {
  if (!request || typeof request !== "object" || typeof request.id !== "string" || !request.id) {
    throw new Error("Each request must have a string id.");
  }

  switch (request.command) {
    case "file-list":
      return (await projectFiles(request.cwd)).listDirectory(request.path);
    case "file-preview":
      return (await projectFiles(request.cwd)).readPreview(request.path);
    case "file-document-range":
      return (await projectFiles(request.cwd)).readDocumentRange(request.path, request.range);
    case "file-media-range":
      return (await projectFiles(request.cwd)).readMediaRange(request.path, request.range);
    case "file-git":
      return (await projectFiles(request.cwd)).gitStatus();
    case "file-git-review": {
      const workspace = await projectFiles(request.cwd);
      return readGitReview(await workspace.localPath(""), request.request);
    }
    case "file-search": {
      const controller = new AbortController();
      fileSearches.set(request.searchId, controller);
      try {
        return await (await projectFiles(request.cwd)).searchFiles(request.query, request.options, controller.signal);
      } finally {
        fileSearches.delete(request.searchId);
      }
    }
    case "file-cancel-search":
      fileSearches.get(request.searchId)?.abort();
      return;
    case "file-watch": {
      const { watchId, cwd, path } = request;
      const files = await projectFiles(cwd);
      fileWatches.get(watchId)?.();
      fileWatches.set(watchId, files.watchDirectory(path, (payload) => {
        writeLine({ type: "file-change", id: watchId, payload });
      }));
      return;
    }
    case "file-unwatch":
      fileWatches.get(request.watchId)?.();
      fileWatches.delete(request.watchId);
      return;
    case "resource-read-tools":
      return resourceSettings.readToolSettings(agentDir);
    case "resource-set-narration-mode":
      resourceSettings.setNarrationMode(agentDir, request.mode);
      return { updated: true };
    case "resource-set-agent-preamble":
      resourceSettings.setAgentPreamble(agentDir, request.preamble);
      await invalidateResourceSessions();
      return { updated: true };
    case "resource-set-codemode-enabled":
      resourceSettings.setCodemodeEnabled(agentDir, request.enabled);
      await invalidateResourceSessions();
      return { updated: true };
    case "resource-set-plugin-enabled":
      resourceSettings.setPluginEnabled(agentDir, request.pluginId, request.enabled);
      await invalidateResourceSessions();
      return { updated: true };
    case "resource-list-skills": {
      const cwd = request.cwd === undefined ? undefined : await resolveWorkspace(request.cwd);
      return resourceSettings.listGlobalSkills(agentDir, { cwd });
    }
    case "resource-set-skill-enabled":
      if (typeof request.skillId !== "string" || !request.skillId.trim() || request.skillId.length > 4096 || typeof request.enabled !== "boolean") {
        throw new Error("Skill enabled setting is invalid.");
      }
      {
        const cwd = request.cwd === undefined ? undefined : await resolveWorkspace(request.cwd);
        resourceSettings.setGlobalSkillEnabled(agentDir, request.skillId, request.enabled, { cwd });
      }
      await invalidateResourceSessions();
      return { updated: true };
    case "resource-read-mcp-config": {
      return resourceSettings.readGlobalMcpConfig(agentDir);
    }
    case "resource-save-mcp-config":
      if (typeof request.text !== "string" || Buffer.byteLength(request.text, "utf8") > 1024 * 1024) {
        throw new Error("MCP config must be text no larger than 1 MB.");
      }
      resourceSettings.saveGlobalMcpConfig(agentDir, request.text);
      await invalidateResourceSessions();
      return { saved: true };
    case "resource-reload":
      await invalidateResourceSessions();
      return { reloaded: true };
    case "model-list": return listModels(request.cwd);
    case "model-get-session": return getModelSettings(request.cwd, request.sessionId);
    case "model-set-session": return setModelSettings(request.cwd, request.sessionId, request.settings);
    case "context-usage": return getContextUsage(request.cwd, request.sessionId);
    case "compact": return compactSession(request);
    case "workspace-root":
      return workspaceRoot;
    case "list-workspaces":
      return listWorkspaces();
    case "create-workspace":
      return createWorkspace(request.name);
    case "model-list-providers":
      return modelSettings.listProviders();
    case "model-list-apis":
      return modelSettings.listApis();
    case "model-list-upstream-models":
      return modelSettings.listUpstreamModels(request.input);
    case "model-set-builtin-model-limits":
      return modelSettings.setBuiltinModelLimits(request.providerId, request.modelId, request.limits).then(() => ({ saved: true }));
    case "model-set-builtin-model-enabled":
    case "model-set-model-enabled":
      return modelSettings.setModelEnabled(request.providerId, request.modelId, request.enabled).then(() => ({ saved: true }));
    case "model-test-network":
      return modelSettings.testNetwork(request.providerId);
    case "model-test-model":
      return modelSettings.testModel(request.providerId, request.modelId);
    case "model-remove-credential":
      return modelSettings.removeCredential(request.providerId).then(() => ({ saved: true }));
    case "model-save-provider-settings":
      return modelSettings.saveProviderSettings(request.providerId, request.baseUrl, request.apiKey).then(() => ({ saved: true }));
    case "model-add-custom-provider":
      return modelSettings.addCustomProvider(request.input).then(() => ({ saved: true }));
    case "model-update-custom-provider":
      return modelSettings.updateCustomProvider(request.input).then(() => ({ saved: true }));
    case "model-remove-custom-provider":
      return modelSettings.removeCustomProvider(request.providerId).then(() => ({ saved: true }));
    case "attachment":
      if (!ATTACHMENT_METHODS.includes(request.method)) throw new Error("附件操作无效。");
      return attachments.controls[request.method](request.input);
    case "create-session":
      return attachments.create(request.reservation, (id) => createSession(request.cwd, id));
    case "fork-session":
      return forkSession(request);
    case "list-sessions":
      return listSessions(request.cwd);
    case "session-history":
      return sessionHistory(request.cwd, request.sessionId, request.format);
    case "read-changes":
    case "preview-changes":
    case "apply-changes": {
      const { sessionId, runId, toolId, action } = request;
      const cwd = await resolveWorkspace(request.cwd);
      if (typeof sessionId !== "string" || !SessionManager.findById(cwd, sessionId, sessionDirectory(cwd))) {
        throw new Error("会话不存在或与工作目录不匹配。");
      }
      if (request.command === "read-changes") return changes.read(sessionId, cwd, runId, toolId);
      if (deletingSessions.has(sessionId) || activeBySession.has(sessionId)) throw new Error("请等待当前任务结束。");
      if (request.command === "preview-changes") return changes.preview(sessionId, cwd, runId, action);
      return changes.apply(sessionId, cwd, runId, action);
    }
    case "update-session":
      return updateSession(request.cwd, request.sessionId, request.changes);
    case "delete-session":
      return deleteSession(request.cwd, request.sessionId);
    case "prompt":
      return startPrompt(request);
    case "update-queue": {
      const run = activeRuns.get(request.runId);
      if (!run?.updateQueue || run.aborted) throw new Error("当前任务已结束或正在停止。");
      await run.updateQueue(parsePromptQueueAction(request.action));
      return { accepted: true };
    }
    case "abort": {
      const run = activeRuns.get(request.runId);
      if (!run) throw new Error("Run is not active.");
      run.aborted = true;
      const session = sessions.get(run.sessionId)?.session;
      session?.clearQueue();
      await session?.abort();
      return { accepted: true, runId: run.runId };
    }
    default:
      throw new Error(`Unsupported worker command: ${String(request.command)}`);
  }
}

writeLine({ type: "ready", promptAttachments: true, editLastTurn: true });

async function respond(request) {
  try {
    const result = await handleRequest(request);
    if (request.command !== "prompt") {
      writeLine({ type: "response", id: request.id, ok: true, result });
    }
  } catch (error) {
    writeLine({
      type: "response",
      id: typeof request?.id === "string" ? request.id : "",
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    writeLine({ type: "response", id: "", ok: false, error: "Invalid request JSON." });
    continue;
  }
  // Long operations must not block previews or commands for other sessions.
  if (["file-search", "file-git", "file-git-review", "compact", "fork-session", "update-queue"].includes(request?.command)) void respond(request);
  else await respond(request);
}

for (const stop of fileWatches.values()) stop();
attachments.close();
projects.close();
for (const controller of fileSearches.values()) controller.abort();
const sessionsToDispose = [...sessions.values()].map(({ session }) => session);
sessions.clear();
await Promise.all(sessionsToDispose.map(disposePiSession));
