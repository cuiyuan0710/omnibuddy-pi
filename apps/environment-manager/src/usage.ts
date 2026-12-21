import Fastify from "fastify";
import type Docker from "dockerode";
import type { CloudEnvironmentUsage } from "@omnibuddy/contracts";
import { allowedCloudOrigin } from "@omnibuddy/contracts/cloud-origin";
import type { Containers } from "./docker.ts";
import type { EnvironmentStore } from "./store.ts";

// Docker returns two samples for stream=false. Report cores, so the UI can
// normalize against this container's quota instead of the host CPU count.
export function containerUsage(stats: Docker.ContainerStats, limitCores: number) {
  const { cpu_stats: cpu, precpu_stats: previous, memory_stats: memory } = stats;
  const elapsed = cpu.system_cpu_usage - previous.system_cpu_usage;
  const consumed = cpu.cpu_usage.total_usage - previous.cpu_usage.total_usage;
  const online = cpu.online_cpus || cpu.cpu_usage.percpu_usage?.length;
  if (!(elapsed > 0 && consumed >= 0 && online > 0 && memory.usage >= 0 && memory.limit > 0)) {
    throw new Error("Missing container statistics");
  }
  // Match docker stats on Linux with cgroup v1 or v2.
  const cache = memory.stats?.total_inactive_file ?? memory.stats?.inactive_file ?? 0;
  return {
    cpu: { usedCores: consumed / elapsed * online, limitCores },
    memory: { usedBytes: memory.usage - (cache < memory.usage ? cache : 0), limitBytes: memory.limit },
  };
}

/** This listener has no administrative handlers. Only the control network can reach it. */
export function createUsageServer(store: EnvironmentStore, docker: Containers) {
  const app = Fastify({ exposeHeadRoutes: false });
  const samples = new Map<string, Promise<CloudEnvironmentUsage>>();

  async function sample(id: string, containerId: string): Promise<CloudEnvironmentUsage> {
    const current = await docker.inspect(id);
    if (!current?.running || current.id !== containerId || current.restarting || current.policyChanged) {
      throw new Error("Container unavailable");
    }
    const usage = containerUsage(await docker.stats(containerId), current.resources.cpu);
    const disk = docker.storage.diskUsage(id);
    return { environmentId: id, ...usage, ...(disk && { disk }) };
  }

  app.get<{ Params: { id: string } }>("/api/environments/usage/:id", async ({ params, headers }, reply) => {
    reply.header("Cache-Control", "no-store");
    const env = store.get(params.id);
    if (!env || env.desired !== "running" || env.status !== "ready" || !env.containerId) {
      return reply.code(404).send({ error: "环境未就绪。" });
    }
    if (!allowedCloudOrigin(env.webOrigin ?? docker.webOrigin, headers.origin)) {
      return reply.code(403).send({ error: "Origin not allowed" });
    }
    // Coalesce simultaneous Web/Desktop reads and never reuse a sample after replacement.
    const { id, containerId } = env;
    let pending = samples.get(containerId);
    if (!pending) {
      pending = sample(id, containerId);
      samples.set(containerId, pending);
      setTimeout(() => samples.delete(containerId), 4500).unref();
    }
    try {
      const result = await pending;
      const latest = store.get(id);
      if (latest?.status === "ready" && latest.containerId === containerId) return result;
    } catch {
      // Do not forward Docker errors or host paths to the public gateway.
    }
    return reply.code(503).send({ error: "暂时无法读取环境资源用量。" });
  });
  return app;
}
