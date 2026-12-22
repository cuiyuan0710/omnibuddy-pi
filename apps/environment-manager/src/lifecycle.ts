import { setTimeout as delay } from "node:timers/promises";
import type { Containers } from "./docker.ts";
import { GatewayUnavailable, type Gateway } from "./gateway.ts";
import { QuotaViolation } from "./storage.ts";
import type { Environment, EnvironmentStore } from "./store.ts";

/** Each pass starts with the actual container, so a manager restart can resume partial work. */
export async function reconcile(env: Environment, store: EnvironmentStore, docker: Containers, gateway: Gateway) {
  const id = env.id;
  let current = await docker.inspect(id);
  // Release pins and rollback history are only valid inside the current isolation policy.
  // Persist the new target once, before touching the container, so retries are idempotent.
  const needsRetarget = env.imageId || env.image !== docker.image || env.webOrigin !== docker.webOrigin
    || env.previous || env.recovery;
  if (env.desired === "running" && needsRetarget &&
    (current ? current.policyChanged : !await docker.isolatedImage(env.imageId ?? env.image))) {
    const latest = store.get(id);
    if (latest?.generation === env.generation && latest.desired === "running") {
      store.command(env, "rebuild", docker.image);
    }
    return;
  }
  if (env.upgradingSince && Date.now() - env.upgradingSince > 90000) {
    store.restore(env, "Upgrade timed out waiting for a healthy Agent");
    return;
  }
  const replacing = current && (current.generation !== env.generation || current.policyChanged);
  if (env.desired === "running" && (!current || replacing || !current.running)) {
    await docker.requireImage(env.imageId ?? env.image);
    await docker.storage.check();
    await docker.networks.ensure(id, current?.id);
    const latest = store.get(id);
    if (latest?.generation !== env.generation || latest.desired !== "running") return;
  }

  if (env.desired !== "running" || replacing) {
    await gateway.unpublish(id);
    docker.storage.forget(id);
    if (current?.running) await docker.stop(current.id);
    await gateway.deregister(id);
    if (env.desired === "stopped") {
      store.observed(env, "stopped", current?.id ?? null);
      return;
    }
    if (env.desired === "removed") {
      if (current) await docker.remove(current.id);
      await docker.networks.remove(id);
      store.forget(env);
      return;
    }
    // Never recursively label a live user tree. Keep the stopped container
    // until storage preparation succeeds, including on retry after a failure.
    await docker.storage.prepare(id);
    if (current) await docker.remove(current.id);
    current = undefined;
  } else if (!current) {
    await docker.storage.prepare(id);
  }

  if (!current) {
    const containerId = await docker.create(env);
    store.observed(env, "starting", containerId);
    await docker.start(containerId);
    return;
  }

  if (current.running && !current.restarting) {
    await docker.networks.ensure(id, current.id);
    try {
      await docker.storage.verify(id);
    } catch (error) {
      if (error instanceof QuotaViolation) {
        try { await gateway.unpublish(id); } finally { await docker.stop(current.id); }
        await gateway.deregister(id);
      }
      throw error;
    }
  }

  if (current.restarting || !current.running) {
    // Docker owns its restart backoff. Do not race it with another start or replace the data mounts.
    if (env.status === "ready") await gateway.unpublish(id);
    const reason = current.oomKilled ? "Agent 因内存不足退出，正在恢复。"
      : current.exitCode ? `Agent 异常退出（退出码 ${current.exitCode}），正在恢复。` : null;
    store.observed(env, "starting", current.id, reason);
    if (!current.restarting) {
      await docker.storage.prepare(id);
      await docker.start(current.id);
    }
    return;
  }

  const instance = current.address && await gateway.healthyInstance(id, current.address);
  if (!instance) {
    if (env.status === "ready") await gateway.unpublish(id);
    store.observed(env, "starting", current.id, env.status === "starting" ? env.error : null);
    return;
  }
  // A successful Admin API write alone does not imply discovery has caught up.
  if (!await gateway.isRouted(id, instance, env.webOrigin ?? undefined)) {
    await gateway.publish(id);
    store.observed(env, "starting", current.id, env.status === "starting" ? env.error : null);
    return;
  }
  store.observed(env, "ready", current.id, null, current.imageId);
}

// Mandatory replacements can already be in progress when deploy.sh requests an upgrade.
export function applyingRelease(env: Environment, image: string) {
  return env.status === "rebuilding" || (env.status === "starting" && !env.imageId && env.image === image);
}

export function watchEnvironments(store: EnvironmentStore, docker: Containers, gateway: Gateway) {
  const active = new Map<string, Promise<void>>();
  function run(env: Environment) {
    if (active.has(env.id)) return;
    const pending = reconcile(env, store, docker, gateway).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      if (reason !== env.error) console.error(env.id, reason);
      const containerId = store.get(env.id)?.containerId ?? null;
      if (error instanceof GatewayUnavailable && env.desired === "running") {
        // Recheck on the next tick. An in-progress rollout still has its 90s rollback deadline.
        store.observed(env, "starting", containerId, reason);
      } else if (env.upgradingSince) store.restore(env, reason);
      else store.observed(env, "failed", containerId, reason);
    }).finally(() => active.delete(env.id));
    active.set(env.id, pending);
  }

  let tick = 0;
  function scan() {
    const full = tick++ % 15 === 0;
    for (const env of store.list()) {
      if (full || !["ready", "stopped", "failed"].includes(env.status)) run(env);
    }
  }
  scan();
  const timer = setInterval(scan, 2000);
  return {
    // Wait for the old Agent's route before checking activity. Never repeat a replacement command.
    async waitForUpgradeCheck(id: string) {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const env = store.get(id);
        if (!env || env.desired !== "running" || applyingRelease(env, docker.image)) return true;
        if (!active.has(id) && env.status !== "starting") return true;
        await delay(500);
      }
      return false;
    },
    async stop() {
      clearInterval(timer);
      await Promise.all(active.values());
    },
  };
}
