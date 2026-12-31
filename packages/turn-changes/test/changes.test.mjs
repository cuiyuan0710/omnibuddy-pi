import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openTurnChangeStore } from "../src/index.ts";
import { limits, openStore } from "../src/store.ts";
import { createCapture } from "../src/capture.ts";

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "omnibuddy-changes-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cwd = join(home, "project");
  await mkdir(cwd);
  const store = openTurnChangeStore(home);
  const dir = join(home, "turn-change-sets", "session");
  const path = (name) => join(cwd, name);
  const read = (name) => readFile(path(name), "utf8");
  async function write(capture, id, name, content) {
    const commit = await capture.prepare(id, path(name), content);
    await writeFile(path(name), content);
    commit?.();
  }
  return { home, cwd, dir, store, path, read, write };
}

test("one detail for multiple edits and a new file, exact undo/redo across restarts, cleanup", async (t) => {
  const { home, cwd, dir, store, path, read, write } = await fixture(t);
  const before = "\uFEFF标题\r\n原文\r\nlast";
  const after = "\uFEFF标题\r\n新文\r\nlast";
  await writeFile(path("old.txt"), before);
  const capture = store.begin("session", cwd, "first");
  await write(capture, "edit", "old.txt", "intermediate");
  await write(capture, "nested/1", "old.txt", after);
  await write(capture, "new", "new.txt", "hello");
  assert.equal((await store.read("session", cwd, "first", "edit"))[0].additions, 1);
  const { record } = await capture.finish();
  assert.deepEqual(record.changes.files.map((item) => [item.kind, item.additions, item.deletions]), [["modified", 1, 1], ["added", 1, 0]]);
  assert.deepEqual((await readdir(dir)).sort(), ["first.json", "index.json"]);
  assert.doesNotMatch(await readFile(join(dir, "index.json"), "utf8"), /intermediate|hello/);
  const reopened = openTurnChangeStore(home);
  assert.match(JSON.stringify(await reopened.read("session", cwd, "first", "nested/1")), /intermediate/);
  assert.doesNotMatch(JSON.stringify(await reopened.read("session", cwd, "first")), /intermediate/);
  assert.deepEqual(await reopened.preview("session", cwd, "first", "undo"), [
    { path: "old.txt", operation: "modify" }, { path: "new.txt", operation: "delete" },
  ]);
  assert.equal(await read("old.txt"), after);
  assert.equal(await read("new.txt"), "hello");
  assert.equal(await reopened.apply("session", cwd, "first", "undo"), "undone");
  assert.equal(await read("old.txt"), before);
  await assert.rejects(read("new.txt"), { code: "ENOENT" });
  assert.equal((await store.list("session", cwd)).get("first").changes.state, "undone");
  await assert.rejects(reopened.preview("session", cwd, "first", "undo"));
  assert.equal((await reopened.preview("session", cwd, "first", "redo"))[1].operation, "create");
  assert.equal(await reopened.apply("session", cwd, "first", "redo"), "applied");
  assert.equal(await read("old.txt"), after);
  assert.equal(await read("new.txt"), "hello");
  await reopened.remove("session", cwd);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
  assert.equal(await read("new.txt"), "hello");
});

test("an external edit blocks the whole operation and never becomes a captured edit", async (t) => {
  const { cwd, store, path, write, read } = await fixture(t);
  const capture = store.begin("session", cwd, "one");
  await write(capture, "a", "a.txt", "valid\n");
  await write(capture, "b", "b.txt", "captured\n");
  await capture.finish();
  assert.ok((await store.preview("session", cwd, "one", "undo")).every((file) => !file.reason));
  await writeFile(path("b.txt"), "external\n");
  const preview = await store.preview("session", cwd, "one", "undo");
  assert.equal(preview[0].reason, undefined);
  assert.match(preview[1].reason, /已被修改/);
  assert.equal(preview[1].contentChanged, true);
  assert.doesNotMatch(JSON.stringify(await store.read("session", cwd, "one")), /external/);
  await assert.rejects(store.apply("session", cwd, "one", "undo"), /已被修改/);
  assert.equal(await read("a.txt"), "valid\n");
  assert.equal(await read("b.txt"), "external\n");
  const next = store.begin("session", cwd, "two");
  await write(next, "a", "b.txt", "one");
  await writeFile(path("b.txt"), "untracked");
  await write(next, "b", "b.txt", "two");
  const { record } = await next.finish();
  assert.equal(record.changes.state, "review-only");
  assert.equal(record.changes.discontinuous, true);
  await assert.rejects(store.preview("session", cwd, "two", "undo"));
  assert.equal(record.changes.files.length, 2);
  await assert.rejects(store.apply("session", cwd, "two", "undo"));
});

test("an incomplete patch set cannot be previewed or partially undone", async (t) => {
  const { cwd, dir, store, write, read } = await fixture(t);
  const capture = store.begin("session", cwd, "one");
  await write(capture, "a", "a.txt", "first");
  await write(capture, "b", "b.txt", "second");
  await capture.finish();
  const path = join(dir, "one.json");
  const detail = JSON.parse(await readFile(path, "utf8"));
  detail.files.pop();
  await writeFile(path, JSON.stringify(detail));
  await assert.rejects(store.preview("session", cwd, "one", "undo"), /不完整/);
  await assert.rejects(store.apply("session", cwd, "one", "undo"), /不完整/);
  assert.equal(await read("a.txt"), "first");
  assert.equal(await read("b.txt"), "second");
});

test("no side files for empty turns, net zero or out-of-scope writes", async (t) => {
  const { cwd, dir, store, path, write } = await fixture(t);
  await writeFile(path("same"), "a");
  const capture = store.begin("session", cwd, "one");
  await write(capture, "a", "same", "b");
  await write(capture, "b", "same", "a");
  await write(capture, "c", ".env", "secret");
  await write(capture, "d", "../outside", "other");
  assert.equal((await capture.finish()).record, undefined);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("pruning limits remove oldest details and index entries together", async (t) => {
  const { home, cwd, dir, path, write } = await fixture(t);
  const db = openStore(home, { ...limits, sessionCount: 2, totalCount: 2 });
  for (const id of ["first", "second", "third", "fourth"]) {
    const capture = createCapture(cwd);
    await write(capture, "call", "file.txt", id);
    const { record, detail } = capture.seal();
    await db.save(id === "fourth" ? "other" : "session", cwd, id, undefined, record, detail);
  }
  assert.deepEqual((await db.load("session")).entries.map((row) => row.runId), ["third"]);
  assert.deepEqual((await readdir(dir)).sort(), ["index.json", "third.json"]);
  await assert.rejects(db.read("session", path("elsewhere"), "third"));
  await assert.rejects(db.read("..", cwd, "third"));
});

test("a byte limit evicts oldest first even when an older small patch would still fit", async (t) => {
  const { home, cwd, write } = await fixture(t);
  async function createDetail(name, size) {
    const capture = createCapture(cwd);
    await write(capture, "call", name, "x".repeat(size));
    return capture.seal();
  }
  const old = await createDetail("old.txt", 10);
  const middle = await createDetail("middle.txt", 2048);
  const latest = await createDetail("new.txt", 1024);
  const size = (data) => Buffer.byteLength(JSON.stringify(data.detail));
  const db = openStore(home, { ...limits, sessionBytes: size(old) + size(middle) });
  for (const [runId, data] of [["old", old], ["middle", middle], ["new", latest]]) {
    await db.save("session", cwd, runId, undefined, data.record, data.detail);
  }
  assert.deepEqual((await db.load("session")).entries.map((entry) => entry.runId), ["new"]);
});
