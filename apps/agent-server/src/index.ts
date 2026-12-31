import { randomUUID } from "node:crypto";
import { access, constants, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { allowedCloudOrigin } from "@omnibuddy/contracts/cloud-origin";
import {
  CLOUD_HEARTBEAT_MS, isCloudEnvironmentId, isCloudMethod, isCloudRead, parseCloudOrigin,
  type CloudEnvironmentInfo, type CloudEvent, type CloudFrame, type CloudWriteRequest,
} from "@omnibuddy/contracts";
import { createAgent } from "./agent.ts";
import { RequestConflict } from "./requests.ts";
import { serveMedia } from "./media.ts";

const environmentId = process.env.ENVIRONMENT_ID;
if (!environmentId || !isCloudEnvironmentId(environmentId)) {
  throw new Error("Missing or invalid ENVIRONMENT_ID");
}
const info: CloudEnvironmentInfo = { environmentId, instanceId: `${environmentId}-${randomUUID()}`, protocol: 2, promptAttachments: true, editLastTurn: true };

const port = Number(process.env.PORT ?? 3100);
const sessionRoot = await realpath(process.env.SESSION_ROOT ?? "/data/omnibuddy/session");
const workspaceRoot = await realpath(process.env.WORKSPACE_ROOT ?? "/workspace");
const base = `/api/environments/${environmentId}/`;
const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const awaitingPong = new WeakSet<WebSocket>();
let stopping = false;

async function checkStorage() {
  const mode = constants.R_OK | constants.W_OK | constants.X_OK;
  await Promise.all([access(sessionRoot, mode), access(workspaceRoot, mode)]);
}

const webOrigin = parseCloudOrigin(process.env.WEB_ORIGIN || "http://127.0.0.1:5173");

// Desktop's main process has no browser Origin. HTTP and WebSocket share this check.
function allowedOrigin(req: IncomingMessage) {
  return allowedCloudOrigin(webOrigin, req.headers.origin);
}

async function readArguments(req: IncomingMessage, turn: boolean, maxArgs: number): Promise<{ args: unknown[]; requestId?: string }> {
  // Attachment chunks fit the ordinary request limit. No file content travels with a turn.
  const limit = (turn ? 16 : 2) * 1024 * 1024;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("请求过大。");
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("请求格式无效。");
  }
  const array = Array.isArray(body);
  const { args, requestId } = array
    ? { args: body, requestId: req.headers["idempotency-key"] }
    : (body ?? {}) as CloudWriteRequest;
  if (!Array.isArray(args) || args.length > maxArgs) throw new Error("请求参数无效。");
  if ((!array || requestId !== undefined) && typeof requestId !== "string") {
    throw new Error("云端请求标识无效。");
  }
  return { args, requestId: typeof requestId === "string" ? requestId : undefined };
}

function broadcast(message: CloudEvent) {
  if (!sockets.clients.size) return;
  const text = JSON.stringify(message);
  for (const socket of sockets.clients) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    if (socket.bufferedAmount > 4 * 1024 * 1024) socket.terminate();
    else socket.send(text);
  }
}

await checkStorage();
const agent = await createAgent(sessionRoot, workspaceRoot, broadcast);
const server = createServer(async (req, res) => {
  function send(status: number, body: object) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }
  const url = URL.parse(req.url ?? "/", "http://localhost");
  if (!url) return send(400, { error: "Invalid request URL" });
  if (req.method === "GET" && url.pathname === "/health") {
    const instance = url.searchParams.get("instance");
    if (stopping || (instance !== null && instance !== info.instanceId)) return send(503, { ready: false });
    try {
      await checkStorage();
      return send(200, { ready: true });
    } catch {
      return send(503, { ready: false });
    }
  }
  if (stopping) return send(503, { error: "环境正在停止。" });
  // Reachable only from a docker exec in this container, outside the public environment route.
  if (req.method === "POST" && url.pathname === "/prepare-upgrade" && req.socket.remoteAddress === "127.0.0.1") {
    const idle = agent.prepareUpgrade();
    return send(idle ? 200 : 409, { idle });
  }
  if (!url.pathname.startsWith(base)) return send(404, { error: "Not found" });
  if (!allowedOrigin(req)) return send(403, { error: "Origin not allowed" });
  const path = url.pathname.slice(base.length);
  if (path.startsWith("media/")) return serveMedia(path.slice(6), req, res);
  if (req.method === "GET" && path === "info") return send(200, info);
  const [group, method, extra] = path.split("/");
  if (req.method !== "POST" || extra !== undefined || !isCloudMethod(group, method)) {
    return send(404, { error: "Not found" });
  }
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
    return send(415, { error: "Expected application/json" });
  }
  try {
    const turn = group === "conversations" && method === "startTurn";
    const queue = group === "conversations" && method === "updateQueue";
    // An omitted SSH host in the fifth argument is serialized as null by the shared client.
    const changes = group === "conversations" && ["readChanges", "previewChanges", "applyChanges"].includes(method);
    const { args, requestId } = await readArguments(req, turn || queue, changes ? 5 : 4);
    if ((group === "attachments" && args[1] != null) || (group === "conversations" && (
      (["list", "create", "listModels"].includes(method) && args[1] != null)
      || (["remove", "history", "getModelSettings", "getContextUsage"].includes(method) && args[2] != null)
      || (["fork", "update", "setModelSettings", "compact"].includes(method) && args[3] != null)
      || (changes && args[4] != null)
    ))) return send(400, { error: "云端环境不接受 SSH 主机。" });
    const target = agent.api[group];
    const handler = Reflect.get(target, method);
    const input = turn || queue ? args[queue ? 1 : 0] as { requestId?: string } | undefined : undefined;
    if (input?.requestId !== undefined && requestId !== undefined && input.requestId !== requestId) {
      throw new RequestConflict("消息标识与请求标识不一致。");
    }
    const key = requestId ?? input?.requestId;
    const invoke = async () => Reflect.apply(handler, target, turn ? [{ ...input, requestId: key }] : args);
    const result = isCloudRead(group, method) ? await invoke() : await agent.write(path, args, key, invoke);
    send(200, { result });
  } catch (error) {
    send(error instanceof RequestConflict ? 409 : 400, { error: error instanceof Error ? error.message : "操作失败。" });
  }
});

server.on("upgrade", (req, socket, head) => {
  if (stopping || !allowedOrigin(req) || req.url !== base + "events") return socket.destroy();
  sockets.handleUpgrade(req, socket, head, (client) => {
    client.on("error", () => client.terminate());
    client.on("pong", () => awaitingPong.delete(client));
    client.send(JSON.stringify({ type: "snapshot", info, active: agent.snapshot() } satisfies CloudEvent));
  });
});

server.listen(port, "0.0.0.0", () => {
  const frame = JSON.stringify({ type: "heartbeat" } satisfies CloudFrame);
  const heartbeat = setInterval(() => {
    for (const client of sockets.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (awaitingPong.has(client)) {
        client.terminate();
        continue;
      }
      awaitingPong.add(client);
      client.ping();
      // Browser JavaScript cannot observe protocol-level pings.
      client.send(frame);
    }
  }, CLOUD_HEARTBEAT_MS);
  function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    server.close(() => void agent.dispose().catch((error) => console.error("Agent shutdown failed", error)));
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
});
