import Fastify from "fastify";
import { parseCloudOrigin } from "@omnibuddy/contracts/cloud-origin";
import { connectDocker } from "./docker.ts";
import { createGateway } from "./gateway.ts";
import { watchEnvironments } from "./lifecycle.ts";
import { environmentStorage } from "./storage.ts";
import { openStore, type Release } from "./store.ts";
import { createUsageServer } from "./usage.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const image = required("AGENT_IMAGE");
const webOrigin = parseCloudOrigin(required("WEB_ORIGIN"));
const consul = required("CONSUL_HTTP_ADDR");
const gateway = createGateway(consul, required("APISIX_ADMIN_URL"), required("APISIX_GATEWAY_URL"), required("APISIX_ADMIN_KEY"));
const store = openStore("/data/manager/environments.sqlite", webOrigin);
const storage = environmentStorage(process.env.ENVIRONMENT_DISK_QUOTA ?? "disabled", store);
await storage.check();
const docker = await connectDocker(image, webOrigin, storage);
await docker.requireImage(image);
const app = Fastify({ bodyLimit: 4096 });

app.get("/health", async (_, reply) => {
  const ready = await gateway.check().catch(() => false);
  return reply.code(ready ? 200 : 503).send({ ready });
});
app.get("/environments", async () => store.list());
app.post<{ Body: { userId: string; name: string } }>("/environments", {
  schema: {
    body: {
      type: "object",
      required: ["userId", "name"],
      properties: {
        userId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
        name: { type: "string", pattern: "\\S", maxLength: 100 },
      },
    },
  },
}, async ({ body }, reply) => {
  try {
    await storage.check();
  } catch (error) {
    return reply.code(503).send({ error: error instanceof Error ? error.message : String(error) });
  }
  return reply.code(202).send(store.create(body.userId, body.name.trim(), image));
});

type ById = { Params: { id: string } };
app.get<ById>("/environments/:id", async ({ params }, reply) => {
  return store.get(params.id) ?? reply.code(404).send({ error: "Environment not found" });
});

app.get<ById>("/environments/:id/limits", async ({ params }, reply) => {
  const env = store.get(params.id);
  if (!env) return reply.code(404).send({ error: "Environment not found" });
  const current = await docker.inspect(env.id);
  if (!current) return { id: env.id, status: "missing container" };
  if (current.policyChanged) return { id: env.id, status: "replacement required" };
  return { id: env.id, status: env.status, ...current.resources,
    disk: await storage.verify(env.id) };
});

for (const operation of ["upgrade", "rollback"] as const) {
  app.post<ById>(`/environments/:id/${operation}`, async ({ params }, reply) => {
    const env = store.get(params.id);
    if (!env) return reply.code(404).send({ error: "Environment not found" });
    if (operation === "upgrade" && env.desired === "running") {
      // A mandatory replacement may already be in progress when deploy.sh calls us.
      if (env.status === "rebuilding" || (env.status === "starting" && !env.imageId && env.image === image)) {
        return reply.code(202).send(env);
      }
      if (env.status === "failed") return reply.code(503).send({ error: env.error ?? "Agent failed to start" });
    }
    if (env.desired !== "running" || env.status !== "ready") return { skipped: env.status };
    if (operation === "rollback" && !env.previous) return { skipped: "no previous release" };
    const current = await docker.inspect(env.id);
    if (current?.policyChanged) {
      if (operation === "rollback") return { skipped: "replacement required" };
      const latest = store.get(env.id);
      if (latest?.generation !== env.generation || latest.desired !== "running") return { skipped: "container changed" };
      return reply.code(202).send(store.command(env, "rebuild", image));
    }
    if (!current?.running || current.generation !== env.generation) return { skipped: "container changed" };
    const next: Release = operation === "rollback"
      ? JSON.parse(env.previous!)
      : { image, imageId: await docker.requireImage(image), webOrigin };
    if (current.imageId === next.imageId
      && current.webOrigin === next.webOrigin && env.image === next.image) {
      return { skipped: "up to date" };
    }
    await storage.check();
    await docker.requireImage(current.imageId);
    if (operation === "rollback") await docker.requireImage(next.imageId);
    const activity = await docker.prepareUpgrade(current.id);
    if (activity === "busy") return { skipped: "busy" };
    const latest = store.get(env.id);
    if (latest?.status !== "ready" || latest.generation !== env.generation || latest.containerId !== current.id) {
      return reply.code(409).send({ error: "Environment changed during upgrade" });
    }
    return reply.code(202).send(store.upgrade(env, {
      image: env.image, imageId: current.imageId, webOrigin: current.webOrigin ?? webOrigin,
    }, next, operation));
  });
}

for (const operation of ["start", "stop", "rebuild", "remove"] as const) {
  const remove = operation === "remove";
  app.route<ById>({
    method: remove ? "DELETE" : "POST",
    url: remove ? "/environments/:id" : `/environments/:id/${operation}`,
    async handler({ params }, reply) {
      const env = store.get(params.id);
      if (!env) return reply.code(404).send({ error: "Environment not found" });
      if (env.desired === "removed") return reply.code(409).send({ error: "Removal in progress" });
      if (env.upgradingSince) return reply.code(409).send({ error: "Upgrade in progress" });
      return reply.code(202).send(store.command(env, operation, image));
    },
  });
}

// Docker privileges stay inside this container. Operators use docker compose exec.
const usage = createUsageServer(store, docker);
await usage.listen({ host: docker.networks.controlAddress, port: 3201 });
await app.listen({ host: "127.0.0.1", port: 3200 });
const stopWatching = watchEnvironments(store, docker, gateway);
async function shutdown() {
  await Promise.all([app.close(), usage.close()]);
  await stopWatching();
  store.close();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
