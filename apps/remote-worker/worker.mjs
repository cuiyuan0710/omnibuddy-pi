#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, stat, unlink } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { format } from "node:util";

// Keep the runtime version available without starting a Pi session.  The
// desktop client uses this lightweight command to distinguish a preinstalled
// worker from a container that still needs the OmniBuddy runtime.
const workerVersion = process.env.OMNIBUDDY_WORKER_VERSION ?? "0.2.20";
if (process.argv.includes("--version")) {
  process.stdout.write(`${JSON.stringify({
    name: "omnibuddy-remote-worker",
    version: workerVersion,
    protocolVersion: 4,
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
const { readPiRuns, runPiPrompt } = await import("./transcript.ts");
const resourceSettings = await import("./resources.mjs");
const { workspaceFiles } = await import("./workspace-files.ts");

// stdout is the machine-readable SSH protocol; keep library diagnostics on stderr.
for (const method of ["log", "info", "debug", "warn", "error"]) {
  console[method] = (...args) => process.stderr.write(`${format(...args)}\n`);
}

const sessions = new Map();
const pendingSessions = new Map();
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

function validateWorkspaceName(name) {
  if (typeof name !== "string" || name.length === 0 || name !== name.trim()) {
    throw new Error("Workspace name must be a non-empty single directory name.");
  }
  if (name === "." || name === ".." || /[\\/\0\x00-\x1f\x7f]/u.test(name) || Buffer.byteLength(name, "utf8") > 255) {
    throw new Error("Workspace name contains unsupported characters or is too long.");
  }

  const candidate = resolve(workspaceRoot, name);
  if (dirname(candidate) !== workspaceRoot) {
    throw new Error("Workspace must be a single directory directly inside /workspaces.");
  }
  return candidate;
}

async function listWorkspaces() {
  const entries = await readdir(workspaceRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

async function createWorkspace(name) {
  const path = validateWorkspaceName(name);
  await mkdir(path);
  const actualPath = await realpath(path);
  if (dirname(actualPath) !== workspaceRoot) {
    throw new Error("Workspace must be created directly inside /workspaces.");
  }
  return { name, cwd: name };
}

async function createConfiguredSession(projectCwd, sessionManager, hasExistingSession) {
  const resources = await resourceSettings.createOmniResourceLoader({
    cwd: projectCwd,
    agentDir,
    resourcesDir: agentDir,
  });
  return createAgentSession({
    cwd: projectCwd,
    agentDir,
    sessionManager,
    ...resources,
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
  const session = await openSession(cwd, sessionId);
  const runtime = await createAgentModelRuntime(agentDir);
  const model = runtime.getModel(settings?.providerId, settings?.modelId);
  if (!model) throw new Error("所选模型不可用，请检查模型配置和登录状态。");
  await session.setModel(model);
  session.setThinkingLevel(settings.thinkingLevel);
}

async function getContextUsage(cwd, sessionId) {
  const usage = (await openSession(cwd, sessionId)).getContextUsage();
  return usage ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent } : null;
}

function isWithinRoot(path) {
  const pathFromRoot = relative(workspaceRoot, path);
  return pathFromRoot === "" || (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot));
}

async function resolveWorkspace(cwd) {
  if (typeof cwd !== "string" || cwd.trim() === "") {
    throw new Error("A workspace directory is required.");
  }
  const candidate = isAbsolute(cwd) ? resolve(cwd) : resolve(workspaceRoot, cwd);
  if (!isWithinRoot(candidate)) throw new Error("Workspace must be inside /workspaces.");
  let existingParent = candidate;
  let actualParent;
  while (!actualParent) {
    try {
      actualParent = await realpath(existingParent);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      if (dirname(existingParent) === existingParent) throw error;
      existingParent = dirname(existingParent);
    }
  }
  if (!isWithinRoot(actualParent)) throw new Error("Workspace must be inside /workspaces.");
  await mkdir(candidate, { recursive: true });
  const actual = await realpath(candidate);
  if (!isWithinRoot(actual) || actual === workspaceRoot) {
    throw new Error("Choose a project folder inside /workspaces.");
  }
  return actual;
}

async function resolveExistingWorkspace(cwd) {
  if (typeof cwd !== "string" || cwd.trim() === "") {
    throw new Error("A workspace directory is required.");
  }
  const candidate = isAbsolute(cwd) ? resolve(cwd) : resolve(workspaceRoot, cwd);
  if (!isWithinRoot(candidate)) throw new Error("Workspace must be inside /workspaces.");
  const actual = await realpath(candidate);
  if (!isWithinRoot(actual) || actual === workspaceRoot || !(await stat(actual)).isDirectory()) {
    throw new Error("Choose an existing project folder inside /workspaces.");
  }
  return actual;
}

async function projectFiles(cwd) {
  const root = await resolveExistingWorkspace(cwd);
  // Only the exact registered directory is a valid root, including after a rename.
  if (root !== cwd || dirname(root) !== workspaceRoot) throw new Error("Invalid project directory.");
  return workspaceFiles(root);
}

function sessionDirectory(cwd) {
  const normalized = resolve(cwd).replace(/\\/g, "/").normalize("NFC");
  const hash = createHash("sha256").update(normalized, "utf8").digest("hex");
  return resolve(agentDir, "sessions", hash);
}

function toSummary(info) {
  return {
    id: info.id,
    cwd: info.cwd,
    title: info.name || info.firstMessage || "新对话",
    createdAt: info.created.getTime(),
    modifiedAt: info.modified.getTime(),
  };
}

async function listSessionInfos(projectCwd) {
  const sessionInfos = await SessionManager.list(projectCwd, sessionDirectory(projectCwd));
  const sessionsById = new Map();
  for (const session of sessionInfos) {
    const existing = sessionsById.get(session.id);
    if (!existing
      || session.messageCount > existing.messageCount
      || (session.messageCount === existing.messageCount
        && session.modified.getTime() > existing.modified.getTime())) {
      sessionsById.set(session.id, session);
    }
  }
  return [...sessionsById.values()].sort((left, right) => right.modified.getTime() - left.modified.getTime());
}

async function listSessions(cwd) {
  const projectCwd = await resolveWorkspace(cwd);
  return (await listSessionInfos(projectCwd)).map(toSummary);
}

async function sessionHistory(cwd, sessionId, format) {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("A session ID is required.");
  const projectCwd = await resolveWorkspace(cwd);
  const directory = sessionDirectory(projectCwd);
  const info = (await listSessionInfos(projectCwd)).find((item) => item.id === sessionId);
  if (!info) return [];
  const manager = SessionManager.open(info.path, directory, projectCwd);
  if (format === "runs") return readPiRuns(manager.getBranch());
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
  } finally {
    deletingSessions.delete(sessionId);
  }
}

async function createSession(cwd) {
  const projectCwd = await resolveWorkspace(cwd);
  const directory = sessionDirectory(projectCwd);
  await mkdir(directory, { recursive: true });
  const manager = SessionManager.create(projectCwd, directory);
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
  const prompt = request.prompt;
  if (typeof prompt !== "string" || prompt.trim() === "") throw new Error("Prompt cannot be empty.");
  if (deletingSessions.has(request.sessionId)) throw new Error("The session is being deleted.");
  if (activeBySession.has(request.sessionId)) throw new Error("This session already has a running turn.");
  const runId = randomUUID();
  activeBySession.set(request.sessionId, runId);
  let session;
  try {
    session = await openSession(request.cwd, request.sessionId);
    if (request.model) await setModelSettings(request.cwd, request.sessionId, request.model);
  } catch (error) {
    if (activeBySession.get(request.sessionId) === runId) activeBySession.delete(request.sessionId);
    throw error;
  }
  const run = { id: request.id, runId, sessionId: request.sessionId, aborted: false };
  activeRuns.set(runId, run);
  writeLine({ type: "response", id: request.id, ok: true, result: { accepted: true, runId } });
  void runPiPrompt(session, prompt, runId, () => run.aborted, (event) => {
    writeLine({
      type: "event",
      id: request.id,
      runId,
      sessionId: request.sessionId,
      sequence: ++sequence,
      payload: event,
    });
  }).then(
    (status) => finishPrompt(run, true, status),
    (error) => finishPrompt(run, false, "failed", error),
  );
}

async function finishPrompt(run, ok, status, error) {
  activeRuns.delete(run.runId);
  if (activeBySession.get(run.sessionId) === run.runId) activeBySession.delete(run.sessionId);
  if (staleSessions.delete(run.sessionId)) {
    const staleSession = sessions.get(run.sessionId)?.session;
    sessions.delete(run.sessionId);
    if (staleSession) await disposePiSession(staleSession);
  }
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
    case "file-pdf-range":
      return (await projectFiles(request.cwd)).readPdfRange(request.path, request.range);
    case "file-media-range":
      return (await projectFiles(request.cwd)).readMediaRange(request.path, request.range);
    case "file-git":
      return (await projectFiles(request.cwd)).gitStatus();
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
      const cwd = request.cwd === undefined ? undefined : await resolveExistingWorkspace(request.cwd);
      return resourceSettings.listGlobalSkills(agentDir, { cwd });
    }
    case "resource-set-skill-enabled":
      if (typeof request.skillId !== "string" || !request.skillId.trim() || request.skillId.length > 4096 || typeof request.enabled !== "boolean") {
        throw new Error("Skill enabled setting is invalid.");
      }
      {
        const cwd = request.cwd === undefined ? undefined : await resolveExistingWorkspace(request.cwd);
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
    case "create-session":
      return createSession(request.cwd);
    case "list-sessions":
      return listSessions(request.cwd);
    case "session-history":
      return sessionHistory(request.cwd, request.sessionId, request.format);
    case "delete-session":
      return deleteSession(request.cwd, request.sessionId);
    case "prompt":
      return startPrompt(request);
    case "abort": {
      const run = activeRuns.get(request.runId);
      if (!run) throw new Error("Run is not active.");
      run.aborted = true;
      await sessions.get(run.sessionId)?.session.abort();
      return { accepted: true, runId: run.runId };
    }
    default:
      throw new Error(`Unsupported worker command: ${String(request.command)}`);
  }
}

writeLine({ type: "ready" });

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
  // Directory walks and Git subprocesses must not block previews or Pi commands.
  if (request?.command === "file-search" || request?.command === "file-git") void respond(request);
  else await respond(request);
}

for (const stop of fileWatches.values()) stop();
for (const controller of fileSearches.values()) controller.abort();
const sessionsToDispose = [...sessions.values()].map(({ session }) => session);
sessions.clear();
await Promise.all(sessionsToDispose.map(disposePiSession));
