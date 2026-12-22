import { afterEach, expect, jest, test } from "bun:test";
import { connectCloudHost, createCloudConnection } from "../src/index.ts";

const original = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
const sockets = [];
const snapshot = { type: "snapshot", info: { environmentId: "env-test", instanceId: "one", protocol: 2 }, active: [] };
class Socket {
  constructor() { sockets.push(this); }
  receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
  close() { this.closed = true; }
}
afterEach(() => {
  Object.assign(globalThis, original);
  sockets.length = 0;
  jest.useRealTimers();
});

test("file reads distinguish missing Agent methods from missing routes and missing files", async () => {
  let response = Response.json({ error: "Not found" }, { status: 404 });
  globalThis.fetch = async () => response;
  const connection = createCloudConnection("http://localhost", "env-test");
  const read = () => connection.request("files", "listDirectory", [{ kind: "daily", sessionId: "one" }, ""]);
  await expect(read()).rejects.toThrow("升级该环境的 Agent");
  response = Response.json({ error_msg: "404 Route Not Found" }, { status: 404 });
  await expect(read()).rejects.toThrow("未找到云端环境");
  response = Response.json({ result: null });
  expect(await read()).toBeNull();
});

test("resource usage stays scoped to the connected environment", async () => {
  const usage = { environmentId: "env-test", cpu: { usedCores: 0.5, limitCores: 2 },
    memory: { usedBytes: 768, limitBytes: 2048 } };
  globalThis.fetch = async (url) => {
    if (url.pathname === "/api/environments/env-test/info") return Response.json(snapshot.info);
    expect(url.pathname).toBe("/api/environments/usage/env-test");
    return Response.json(usage);
  };
  const host = await connectCloudHost("env-test", createCloudConnection("http://localhost", "env-test"));
  expect(await host.cloud.getUsage()).toEqual(usage);
  usage.environmentId = "env-another";
  await expect(host.cloud.getUsage()).rejects.toThrow("不匹配");
});

test("snapshot and heartbeat timeouts recover once, ignoring old sockets and cancelling on release", () => {
  jest.useFakeTimers();
  globalThis.WebSocket = Socket;
  const events = [];
  const connection = createCloudConnection("http://localhost", "env-test");
  const release = connection.subscribe((event) => events.push(event.type));
  jest.advanceTimersByTime(10_500);
  expect(sockets[0].closed).toBe(true);
  sockets[1].receive(snapshot);
  jest.advanceTimersByTime(30_000);
  sockets[1].receive({ type: "heartbeat" });
  jest.advanceTimersByTime(45_500);
  expect(sockets[1].closed).toBe(true);
  sockets[1].receive(snapshot);
  sockets[2].receive({ ...snapshot, info: { ...snapshot.info, instanceId: "two" } });
  expect(events).toEqual(["offline", "snapshot", "offline", "snapshot"]);
  sockets[2].onerror();
  sockets[2].onclose();
  release();
  jest.advanceTimersByTime(30_000);
  expect(sockets.length).toBe(3);
  expect(events.length).toBe(5);
});

test("only replay a transient write failure with the exact same protected body", async () => {
  globalThis.WebSocket = Socket;
  const bodies = [];
  globalThis.fetch = async (_, init) => {
    bodies.push(init.body);
    if (bodies.length === 1) throw new TypeError("connection lost");
    if (bodies.length === 2) return Response.json({ result: { id: "created" } });
    return Response.json({ error: "操作冲突" }, { status: 409 });
  };
  const connection = createCloudConnection("http://localhost", "env-test");
  const release = connection.subscribe(() => {});
  sockets[0].receive(snapshot);
  expect(await connection.request("conversations", "create", [])).toEqual({ id: "created" });
  expect(bodies[1]).toBe(bodies[0]);
  expect(JSON.parse(bodies[0]).requestId).toMatch(/^[a-f0-9]{32}$/);
  await expect(connection.request("conversations", "create", [])).rejects.toThrow("操作冲突");
  expect(bodies.length).toBe(3);
  sockets[0].onerror();
  await expect(connection.request("conversations", "create", [])).rejects.toThrow("连接尚未恢复");
  release();
});
