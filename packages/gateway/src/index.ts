import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { piBuiltinProvidersPath } from "@omnibuddy/contracts/pi-provider";

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? "127.0.0.1";
const agentBaseUrl = new URL(process.env.AGENT_BASE_URL ?? "http://127.0.0.1:8081");
const gatewayToken = process.env.GATEWAY_TOKEN ?? (process.env.NODE_ENV === "production" ? "" : "dev123");
if (!gatewayToken) throw new Error("GATEWAY_TOKEN must be set in production.");

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

function hasValidToken(request: IncomingMessage): boolean {
  if (!gatewayToken) return false;
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice("Bearer ".length));
  const expected = Buffer.from(gatewayToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const pathname = new URL(request.url ?? "/", "http://gateway.local").pathname;
  if (request.method === "GET" && pathname === "/health") {
    sendJson(response, 200, { status: "ok" });
    return;
  }
  if (pathname !== piBuiltinProvidersPath) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "Method not allowed" });
    return;
  }
  if (!hasValidToken(request)) {
    sendJson(response, 401, { error: "Unauthorized" });
    return;
  }

  try {
    const upstream = await fetch(new URL(piBuiltinProvidersPath, agentBaseUrl));
    response.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    sendJson(response, 502, { error: "Agent Server is unavailable" });
  }
}

const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown Gateway error";
    if (!response.headersSent) sendJson(response, 500, { error: message });
    else response.destroy();
  });
});

server.listen(port, host, () => {
  process.stdout.write(`Gateway listening on ${host}:${port}\n`);
});
