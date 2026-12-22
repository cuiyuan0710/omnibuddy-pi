import assert from "node:assert/strict";
import { test } from "node:test";
import { createGateway } from "../src/gateway.ts";
import { reconcile, watchEnvironments } from "../src/lifecycle.ts";
import { environmentStorage, parseDiskUsage } from "../src/storage.ts";
import { openStore } from "../src/store.ts";
import { createUsageServer } from "../src/usage.ts";

const origin = "http://127.0.0.1:5173";

test("upgrade waits for a transient gateway failure without replacing the running Agent", async (t) => {
  const store = openStore(":memory:", origin);
  const env = store.create("test", "one", "agent:old");
  store.observed(env, "ready", "before", null, "sha256:old");
  const docker = {
    image: "agent:new", webOrigin: origin,
    inspect: async () => ({ id: "before", running: true, generation: 1, imageId: "sha256:old", address: "172.19.0.5" }),
    networks: { ensure() {} }, storage: { verify() {} },
  };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 1) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    return Response.json({ environmentId: env.id, instanceId: "one" });
  });
  const gateway = createGateway("http://consul", "http://admin", "http://apisix", "test");
  const watcher = watchEnvironments(store, docker, { ...gateway, healthyInstance: () => "one" });
  t.after(async () => { await watcher.stop(); store.close(); });
  const checked = watcher.waitForUpgradeCheck(env.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(store.get(env.id).error, /APISIX .*ECONNREFUSED/);
  assert.equal(await checked, true);
  const current = store.get(env.id);
  assert.equal(current.status, "ready");
  assert.equal(current.error, null);
  assert.equal(current.generation, 1);
  assert.equal(current.image, "agent:old");
  assert.equal(calls, 2);
});

test("disabled storage never requests kernel quota checks or allocates a project", async () => {
  const store = { quotaProject: () => assert.fail("Unexpected project allocation") };
  const storage = environmentStorage("disabled", store);
  await storage.check();
  assert.equal(await storage.verify("env-test"), "disabled");
  assert.equal(storage.diskUsage("env-test"), undefined);
  assert.throws(() => environmentStorage("invalid", store), /Invalid ENVIRONMENT_DISK_QUOTA/);
});

test("usage is read-only, scoped to the ready container and omits disk without a quota", async (t) => {
  const store = openStore(":memory:", origin);
  const env = store.create("test", "test", "agent");
  let reads = 0;
  let disk;
  const app = createUsageServer(store, {
    webOrigin: origin,
    storage: { diskUsage: () => disk },
    inspect: async (id) => ({ id: store.get(id).containerId, running: true, resources: { cpu: 2 } }),
    async stats(id) {
      reads++;
      assert.equal(id, store.get(env.id).containerId);
      return {
        cpu_stats: { online_cpus: 4, system_cpu_usage: 9000, cpu_usage: { total_usage: 1200 } },
        precpu_stats: { system_cpu_usage: 1000, cpu_usage: { total_usage: 200 } },
        memory_stats: { usage: 900, limit: 2048, stats: { inactive_file: 132 } },
      };
    },
  });
  t.after(async () => { await app.close(); store.close(); });
  const url = "/api/environments/usage/" + env.id;
  assert.equal((await app.inject(url)).statusCode, 404);
  store.observed(env, "ready", "one");
  assert.equal((await app.inject({ url, headers: { origin: "https://example.org" } })).statusCode, 403);
  assert.equal((await app.inject("/environments")).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url })).statusCode, 404);
  assert.equal(reads, 0);
  const [web, desktop] = await Promise.all([app.inject({ url, headers: { origin } }), app.inject(url)]);
  assert.deepEqual(web.json(), {
    environmentId: env.id, cpu: { usedCores: 0.5, limitCores: 2 }, memory: { usedBytes: 768, limitBytes: 2048 },
  });
  assert.deepEqual(desktop.json(), web.json());
  assert.equal(reads, 1);
  disk = parseDiskUsage("project=1000001 used=0 limit=21474836480");
  store.observed(env, "ready", "two");
  assert.deepEqual((await app.inject(url)).json().disk, { usedBytes: 0, limitBytes: 21474836480 });
  assert.equal(reads, 2);
});

test("a stopped environment replaces its incompatible container on start, even if the old Agent never becomes ready", async (t) => {
  const store = openStore(":memory:", origin);
  t.after(() => store.close());
  const env = store.create("test", "one", "agent:old");
  const { id } = env;
  store.observed(env, "ready", "before", null, "sha256:old");
  const calls = [];
  let current = { id: "before", running: true, generation: 1, policyChanged: true };
  const docker = {
    image: "agent:new", webOrigin: origin,
    inspect: async () => current,
    networks: { ensure() {} },
    storage: { check() {}, prepare: (name) => calls.push("prepare " + name), verify() {}, forget() {} },
    requireImage: (ref) => assert.equal(ref, "agent:new"),
    stop() { calls.push("stop"); current.running = false; },
    remove() { calls.push("remove"); },
    create(target) {
      assert.equal(target.id, id);
      assert.equal(target.imageId, null);
      assert.equal(target.previous, null);
      current = { id: "after", policyChanged: false, address: "172.19.0.5", generation: target.generation,
        imageId: "sha256:new", running: false };
      calls.push("create");
      return current.id;
    },
    start() { current.running = true; calls.push("start"); },
  };
  const gateway = {
    unpublish() {}, deregister() {}, healthyInstance: () => id + "-instance", isRouted: () => true,
  };
  const step = () => reconcile(store.get(id), store, docker, gateway);
  store.command(store.get(id), "stop", docker.image);
  await step();
  assert.equal(store.get(id).status, "stopped");
  assert.deepEqual(calls, ["stop"]);
  store.command(store.get(id), "start", docker.image);
  await step();
  assert.equal(store.get(id).status, "rebuilding");
  await step();
  await step();
  assert.equal(store.get(id).generation, 2);
  assert.equal(store.get(id).status, "ready");
  assert.equal(store.get(id).imageId, "sha256:new");
  assert.deepEqual(calls, ["stop", "prepare " + id, "remove", "create", "start"]);
});

test("quota projects survive rebuilds and cannot be reused after removal", (t) => {
  const store = openStore(":memory:", origin);
  t.after(() => store.close());
  const a = store.create("test", "one", "agent");
  const project = store.quotaProject(a.id);
  assert.ok(project.projectId > 1000000);
  assert.equal(project.configured, false);
  store.markQuotaConfigured(a.id);
  const rebuilt = store.command(a, "rebuild", "agent:new");
  assert.deepEqual(store.quotaProject(rebuilt.id), { ...project, configured: true });
  store.forget(store.command(rebuilt, "remove", "agent"));
  const b = store.create("test", "two", "agent:new");
  assert.notEqual(store.quotaProject(b.id).projectId, project.projectId);
});
