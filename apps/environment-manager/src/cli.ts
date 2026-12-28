import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import Docker from "dockerode";
import type { CloudEnvironmentInfo, CloudEvent, ConversationSummary, WorkspaceProject } from "@omnibuddy/contracts";
import { runAgentCheck } from "./docker.ts";
import type { Environment, Release } from "./store.ts";

const api = "http://127.0.0.1:3200/environments";
const gateway = process.env.APISIX_GATEWAY_URL;

async function request<T>(method: string, path = "", body?: unknown, timeout = 5000): Promise<T> {
  const result = await fetch(api + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!result.ok) throw new Error(`${method} ${path}: ${await result.text()}`);
  return await result.json() as T;
}

const list = () => request<Environment[]>("GET");
const create = (userId: string, name: string) => request<Environment>("POST", "", { userId, name });

async function waitFor(env: Environment, target: "ready" | "stopped" | "removed") {
  // The first start may need to assign an existing tree to its quota project.
  const deadline = Date.now() + (target === "ready" ? 240000 : 90000);
  while (Date.now() < deadline) {
    const current = (await list()).find((entry) => entry.id === env.id);
    if (target === "removed" && !current) return;
    if (!current) throw new Error(`Missing ${env.id}`);
    if (current.status === target) {
      if (env.upgradingSince && current.generation !== env.generation) {
        throw new Error(`${current.id}: restored ${current.image} after ${current.lastUpgradeError ?? "version changed"}`);
      }
      return current;
    }
    if (current.status === "failed") throw new Error(`${current.id}: ${current.error}`);
    await delay(1000);
  }
  throw new Error(`Timed out waiting for ${env.id} (${target})`);
}

async function deployAgents(operation: "upgrade" | "rollback", target: string) {
  if (target !== "--all" && !/^env-[0-9a-f-]{36}$/.test(target)) {
    throw new Error("Specify an environment ID or --all");
  }
  const ids = target === "--all" ? (await list()).map((env) => env.id) : [target];
  for (const id of ids) {
    try {
      const result = await request<Environment | { skipped: string }>("POST", `/${id}/${operation}`, undefined, 40000);
      if ("skipped" in result) {
        console.log(id, "skipped:", result.skipped);
        continue;
      }
      console.log(id, operation, result.image);
      const ready = await waitFor(result, "ready");
      console.log(id, "ready", ready!.image, ready!.webOrigin);
    } catch (error) {
      console.error(id, error instanceof Error ? error.message : error);
      // Stop the rollout on the first failure. A new call skips already upgraded environments.
      process.exitCode = 1;
      return;
    }
  }
}

async function action(id: string, operation: string) {
  if (!/^env-[0-9a-f-]{36}$/.test(id)) throw new Error("Expected an environment ID");
  if (operation === "remove") {
    const env = await request<Environment>("DELETE", `/${id}`);
    await waitFor(env, "removed");
    return { id, status: "removed" };
  }
  const env = await request<Environment>("POST", `/${id}/${operation}`);
  return waitFor(env, operation === "stop" ? "stopped" : "ready");
}

async function info(id: string) {
  const response = await fetch(`${gateway}/api/environments/${id}/info`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, `Gateway response for ${id}`);
  const result = await response.json() as CloudEnvironmentInfo;
  assert.equal(result.environmentId, id);
  assert.ok(result.instanceId);
  return result;
}

async function waitForRouteRemoval(id: string) {
  for (let i = 0; i < 20; i++) {
    const response = await fetch(`${gateway}/api/environments/${id}/info`, { signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    if (response.status === 404) return;
    await delay(500);
  }
  throw new Error(`Stopped environment still routed: ${id}`);
}

async function agentRequest<T>(id: string, operation: string, args: unknown[], requestId?: string): Promise<T> {
  const response = await fetch(`${gateway}/api/environments/${id}/${operation}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestId ? { requestId, args } : args),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`${operation}: ${response.status} ${await response.text()}`);
  return (await response.json() as { result: T }).result;
}

function agent<T>(id: string, operation: string, ...args: unknown[]) {
  return agentRequest<T>(id, operation, args);
}

async function checkAgent(info: CloudEnvironmentInfo) {
  const id = info.environmentId;
  const url = new URL(`/api/environments/${id}/events`, gateway);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  const first = new Promise<CloudEvent>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Missing WebSocket snapshot")), 10000);
    socket.onmessage = (event) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(event.data)));
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Gateway WebSocket failed"));
    };
  });
  try {
    assert.deepEqual(await first, { type: "snapshot", info, active: [] });
  } finally {
    socket.close();
  }
  const project = await agent<WorkspaceProject>(id, "projects/openWorkspace", "sample");
  assert.equal(project.path, `/workspace/${project.id}`);
  const requestId = crypto.randomUUID().replaceAll("-", "");
  const createSession = () => agentRequest<ConversationSummary>(id, "conversations/create", [project.id], requestId);
  const [session, duplicate] = await Promise.all([createSession(), createSession()]);
  assert.deepEqual(duplicate, session);
  assert.equal(session.cwd, project.path);
  assert.deepEqual(await agent(id, "conversations/history", session.id, session.cwd), []);
  await agent(id, "resources/setNarrationMode", "concise");
  return { project, session, createSession };
}

async function checkIsolation(a: Environment, b: Environment) {
  const docker = new Docker({ socketPath: "/var/run/docker.sock" });
  const [left, right] = await Promise.all([a, b].map(async (env) => {
    const { network, cpu, memoryGiB, swapGiB, readOnlyRoot, disk } = await request<{
      network: string; cpu: number; memoryGiB: number; swapGiB: number; readOnlyRoot: boolean; disk: string;
    }>("GET", `/${env.id}/limits`);
    assert.deepEqual([cpu, memoryGiB, swapGiB, readOnlyRoot], [2, 2, 0, true]);
    if (process.env.ENVIRONMENT_DISK_QUOTA === "required") assert.match(disk, /limit=21474836480$/);
    else assert.equal(disk, "disabled");
    const details = await docker.getNetwork(network).inspect();
    const address = details.Containers?.[env.containerId!]?.IPv4Address.split("/")[0];
    assert.ok(address);
    return { network, address, disk };
  }));
  assert.notEqual(left.network, right.network);
  if (process.env.ENVIRONMENT_DISK_QUOTA === "required") {
    assert.notEqual(left.disk.split(" ")[0], right.disk.split(" ")[0]);
  }
  // Probe only the temporary Agents and their own bridge's infrastructure.
  const peers = await docker.listContainers({ filters: { network: [left.network] } });
  const targets = [[right.address, 3100]];
  for (const [service, port] of [["apisix", 9080], ["consul", 8500]] as const) {
    const peer = peers.find((item) => item.Labels["com.docker.compose.service"] === service);
    const address = peer?.NetworkSettings.Networks[left.network]?.IPAddress;
    assert.ok(address);
    targets.push([address, port]);
  }
  const result = await runAgentCheck(docker.getContainer(a.containerId!), `
      import { connect } from "node:net";
      const reachable = ([host, port]) => new Promise(resolve => {
        const socket = connect({ host, port, timeout: 1500 });
        const end = ok => { socket.destroy(); resolve(ok); };
        socket.once("connect", () => end(true)).once("timeout", () => end(false)).once("error", () => end(false));
      });
      if (!await reachable(["127.0.0.1", 3100])) process.exit(2);
      if ((await Promise.all(JSON.parse(process.argv[1]).map(reachable))).some(Boolean)) process.exit(1);
    `, JSON.stringify(targets));
  assert.equal(result, 0, "Unexpected access to another Agent or a shared service");
}

async function check() {
  const created: Environment[] = [];
  try {
    for (const name of ["a", "b"]) created.push(await create(`test-${name}`, `cloud-check-${name}`));
    const [a, b] = created;
    console.log("Waiting for two isolated routes", a.id, b.id);
    const [left, right] = await Promise.all(created.map((env) => waitFor(env, "ready")));
    await checkIsolation(left!, right!);
    console.log("Verified CPU, memory, read-only root, distinct bridges and denied outbound connections.");
    const first = await info(a.id);
    const second = await info(b.id);
    assert.notEqual(first.instanceId, second.instanceId);
    const { project, session, createSession } = await checkAgent(first);
    assert.deepEqual(await agent(b.id, "projects/list"), []);
    await action(a.id, "stop");
    await waitForRouteRemoval(a.id);
    assert.deepEqual(await info(b.id), second);
    await action(a.id, "start");
    const restarted = await info(a.id);
    assert.notEqual(restarted.instanceId, first.instanceId);
    await action(a.id, "rebuild");
    assert.notEqual((await info(a.id)).instanceId, restarted.instanceId);
    assert.deepEqual(await createSession(), session);
    assert.deepEqual(await info(b.id), second);
    assert.deepEqual(await agent(a.id, "projects/list"), [project]);
    assert.deepEqual(await agent(a.id, "conversations/list", project.id), [session]);
    assert.equal((await agent<{ narrationMode: string }>(a.id, "resources/readToolSettings")).narrationMode, "concise");
    await agent(a.id, "conversations/remove", session.id, session.cwd);
    assert.deepEqual(await agent(a.id, "conversations/list", project.id), []);
    console.log("Verified WebSocket, request deduplication, workspace, session metadata and settings persistence.");
    console.log("Verified two environments, stop/start, rebuild and gateway routing.");
  } finally {
    for (const env of created) {
      try {
        await action(env.id, "remove");
      } catch (error) {
        console.error("Could not remove test environment", env.id, error);
        process.exitCode = 1;
      }
    }
  }
}

const [operation, arg, name] = process.argv.slice(2);
switch (operation) {
  case "check": await check(); break;
  case "limits": {
    const matches = (await list()).filter((env) => !arg || env.id === arg);
    if (arg && !matches.length) throw new Error("Environment not found");
    for (const env of matches) console.log(await request("GET", `/${env.id}/limits`));
    break;
  }
  case "list": {
    console.log("Target:", process.env.AGENT_IMAGE, process.env.WEB_ORIGIN);
    console.table((await list()).map((env) => ({
      id: env.id, userId: env.userId, name: env.name, status: env.status, image: env.image,
      digest: env.imageId?.slice(7, 19), origin: env.webOrigin,
      previous: env.previous ? (JSON.parse(env.previous) as Release).image : null,
      error: env.error ?? env.lastUpgradeError,
    })));
    break;
  }
  case "upgrade":
  case "rollback": await deployAgents(operation, arg); break;
  case "create": {
    const env = await create(arg, name);
    console.log("Created", env.id);
    console.log(await waitFor(env, "ready"));
    break;
  }
  case "stop-all":
    for (const env of await list()) {
      if (env.desired !== "removed") await action(env.id, "stop");
    }
    break;
  case "start":
  case "stop":
  case "rebuild":
  case "remove":
    console.log(await action(arg, operation));
    break;
  default:
    throw new Error("Use list | limits [id] | create <userId> <name> | start|stop|rebuild|remove <id> | upgrade|rollback <id|--all>");
}
