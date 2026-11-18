#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { format } from "node:util";

// Keep the runtime version available without starting a Pi session.  The
// desktop client uses this lightweight command to distinguish a preinstalled
// worker from a container that still needs the OmniBuddy runtime.
const workerVersion = process.env.OMNIBUDDY_WORKER_VERSION ?? "0.1.0";
if (process.argv.includes("--version")) {
  process.stdout.write(`${JSON.stringify({
    name: "omnibuddy-remote-worker",
    version: workerVersion,
    protocolVersion: 1,
    node: process.versions.node,
  })}\n`);
  process.exit(0);
}

const { createAgentSession, ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
const workspaceRoot = await realpath(process.env.OMNIBUDDY_WORKSPACE_ROOT ?? "/workspaces");
const agentDir = resolve(process.env.OMNIBUDDY_AGENT_DIR ?? "/var/lib/omnibuddy/agent");
await mkdir(agentDir, { recursive: true });

// stdout is the machine-readable SSH protocol; keep library diagnostics on stderr.
for (const method of ["log", "info", "debug", "warn", "error"]) {
  console[method] = (...args) => process.stderr.write(`${format(...args)}\n`);
}

const sessions = new Map();
const activeRuns = new Map();
const activeBySession = new Map();
let sequence = 0;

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

async function setApiKey(provider, apiKey) {
  if (activeRuns.size > 0) throw new Error("Wait for active Pi turns to finish before changing model credentials.");
  const providers = new Set(["anthropic", "openai", "google", "openrouter", "deepseek"]);
  if (!providers.has(provider)) throw new Error("Unsupported model provider.");
  if (typeof apiKey !== "string" || apiKey.trim() !== apiKey || apiKey.length < 8 || apiKey.length > 4096 || /[\r\n\0]/u.test(apiKey)) {
    throw new Error("API key is empty or contains unsupported characters.");
  }
  const authFile = resolve(agentDir, "auth.json");
  let auth = {};
  try {
    auth = JSON.parse(await readFile(authFile, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) throw new Error("Pi auth.json has an unsupported format.");
  auth[provider] = { type: "api_key", key: apiKey };
  const temporaryPath = `${authFile}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(auth, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, authFile);
  await chmod(authFile, 0o600);
  const providerFile = resolve(agentDir, "default-provider");
  const providerTemporaryPath = `${providerFile}.${randomUUID()}.tmp`;
  await writeFile(providerTemporaryPath, `${provider}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(providerTemporaryPath, providerFile);
  await chmod(providerFile, 0o600);
  for (const { session } of sessions.values()) session.dispose();
  sessions.clear();
}

async function createConfiguredSession(projectCwd, sessionManager) {
  const providerFile = resolve(agentDir, "default-provider");
  let provider;
  try {
    provider = (await readFile(providerFile, "utf8")).trim();
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const modelRuntime = await ModelRuntime.create({
    authPath: resolve(agentDir, "auth.json"),
    modelsPath: resolve(agentDir, "models.json"),
  });
  let model;
  if (provider) {
    model = (await modelRuntime.getAvailable()).find((candidate) => candidate.provider === provider);
    if (!model) throw new Error(`No available model is configured for ${provider}. Save a valid provider API key in Remote Host settings.`);
  }
  return createAgentSession({
    cwd: projectCwd,
    agentDir,
    sessionManager,
    modelRuntime,
    ...(model ? { model } : {}),
  });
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

async function listSessions(cwd) {
  const projectCwd = await resolveWorkspace(cwd);
  const sessionInfos = await SessionManager.list(projectCwd, sessionDirectory(projectCwd));
  return sessionInfos.map(toSummary);
}

async function sessionHistory(cwd, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) throw new Error("A session ID is required.");
  const projectCwd = await resolveWorkspace(cwd);
  const directory = sessionDirectory(projectCwd);
  const info = (await SessionManager.list(projectCwd, directory)).find((item) => item.id === sessionId);
  if (!info) return [];
  const manager = SessionManager.open(info.path, directory, projectCwd);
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
  const projectCwd = await resolveWorkspace(cwd);
  const cached = sessions.get(sessionId);
  if (cached) {
    if (cached.cwd !== projectCwd) throw new Error("Session does not belong to this project.");
    return cached.session;
  }

  const directory = sessionDirectory(projectCwd);
  const info = (await SessionManager.list(projectCwd, directory)).find((item) => item.id === sessionId);
  const sessionManager = info
    ? SessionManager.open(info.path, directory, projectCwd)
    : SessionManager.create(projectCwd, directory, { id: sessionId });
  const { session } = await createConfiguredSession(projectCwd, sessionManager);
  sessions.set(sessionId, { cwd: projectCwd, session });
  return session;
}

async function startPrompt(request) {
  const prompt = request.prompt;
  if (typeof prompt !== "string" || prompt.trim() === "") throw new Error("Prompt cannot be empty.");
  if (activeBySession.has(request.sessionId)) throw new Error("This session already has a running turn.");
  const runId = randomUUID();
  activeBySession.set(request.sessionId, runId);
  let session;
  try {
    session = await openSession(request.cwd, request.sessionId);
  } catch (error) {
    if (activeBySession.get(request.sessionId) === runId) activeBySession.delete(request.sessionId);
    throw error;
  }
  const run = { id: request.id, runId, sessionId: request.sessionId, aborted: false, settledAborted: false };
  activeRuns.set(runId, run);

  const unsubscribe = session.subscribe((event) => {
    if (event.type === "agent_settled" && event.aborted) run.settledAborted = true;
    writeLine({
      type: "event",
      id: request.id,
      runId,
      sessionId: request.sessionId,
      sequence: ++sequence,
      payload: event,
    });
  });

  writeLine({ type: "response", id: request.id, ok: true, result: { accepted: true, runId } });
  void session.prompt(prompt).then(
    () => finishPrompt(run, true, run.aborted || run.settledAborted ? "cancelled" : "completed"),
    (error) => finishPrompt(run, false, "failed", error),
  ).finally(unsubscribe);
}

function finishPrompt(run, ok, status, error) {
  activeRuns.delete(run.runId);
  if (activeBySession.get(run.sessionId) === run.runId) activeBySession.delete(run.sessionId);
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
    case "workspace-root":
      return workspaceRoot;
    case "list-workspaces":
      return listWorkspaces();
    case "create-workspace":
      return createWorkspace(request.name);
    case "set-api-key":
      return setApiKey(request.provider, request.apiKey).then(() => ({ saved: true }));
    case "create-session":
      return createSession(request.cwd);
    case "list-sessions":
      return listSessions(request.cwd);
    case "session-history":
      return sessionHistory(request.cwd, request.sessionId);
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

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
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

for (const { session } of sessions.values()) session.dispose();
