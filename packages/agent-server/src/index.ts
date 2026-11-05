import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { listPiBuiltinProviders } from "@omnibuddy/agent-pi/providers";
import { piBuiltinProvidersPath } from "@omnibuddy/contracts/pi-provider";

const port = Number(process.env.PORT ?? 8081);
const host = process.env.HOST ?? "127.0.0.1";

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const pathname = new URL(request.url ?? "/", "http://agent.local").pathname;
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

  try {
    sendJson(response, 200, listPiBuiltinProviders());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown Pi SDK error";
    sendJson(response, 500, { error: message });
  }
}

const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown server error";
    if (!response.headersSent) sendJson(response, 500, { error: message });
    else response.destroy();
  });
});

server.listen(port, host, () => {
  process.stdout.write(`Agent Server listening on ${host}:${port}\n`);
});
