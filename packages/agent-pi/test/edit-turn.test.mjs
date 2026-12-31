import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { createAgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { openTurnChangeStore } from "@omnibuddy/turn-changes";
import { attachmentPolicy } from "../../contracts/src/prompt.ts";
import { openAttachmentStore } from "../../project-store/src/attachments.ts";
import { readPiRuns, RUN_START, startPiPrompt } from "../src/transcript.ts";

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "omnibuddy-edit-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null });
  const provider = fauxProvider();
  modelRuntime.registerNativeProvider(provider.provider);
  provider.setResponses([fauxAssistantMessage("new answer"), fauxAssistantMessage("one more")]);
  const manager = SessionManager.create(cwd, join(cwd, "sessions", "a".repeat(64)));
  const id = manager.getSessionId();
  const store = openTurnChangeStore(cwd);
  const file = join(cwd, "example.txt");
  const capture = store.begin(id, cwd, "old");
  await writeFile(file, "before");
  const commit = await capture.prepare("write", file, "after");
  await writeFile(file, "after");
  commit();
  manager.appendCustomEntry(RUN_START, { runId: "old", requestId: "one" });
  manager.appendMessage({ role: "user", content: "old prompt", timestamp: 1 });
  manager.appendCustomEntry("omnibuddy.run-input", { runId: "old", mode: "steer", deliveredAt: 2 });
  manager.appendMessage({ role: "user", content: "extra", timestamp: 2 });
  manager.appendCustomEntry("omnibuddy.run-end", { runId: "old", status: "cancelled", hasChanges: true });
  await capture.finish(manager.getSessionFile());
  const { session } = await createAgentSession({
    cwd, agentDir: cwd, sessionManager: manager, modelRuntime, model: provider.getModel(), tools: ["ls"],
  });
  t.after(() => session.dispose());
  const edit = (files, runId = "old", next = "new") => startPiPrompt(session, {
    prompt: next, requestId: next, edit: { runId, files },
  }, next, () => false, () => {}, undefined, store);
  const history = () => readPiRuns(SessionManager.open(manager.getSessionFile()).getBranch());
  return { edit, history, id, store, file, session, manager, cwd };
}

test("edit rechecks disk after preview and keep replaces only the conversation", async (t) => {
  const { edit, history, id, store, file, session, manager, cwd } = await setup(t);
  assert.equal((await store.preview(id, cwd, "old", "undo"))[0].reason, undefined);
  await writeFile(file, "manual");
  await assert.rejects(edit("undo"), /已被修改/);
  assert.equal(history()[0].inputs[0].prompt, "extra");
  await assert.rejects(edit("none"), /文件变更状态/);
  assert.equal(await (await edit("keep")).completion, "completed");
  assert.equal(await readFile(file, "utf8"), "manual");
  assert.equal(session.sessionId, id);
  assert.deepEqual(history().map((run) => run.prompt), ["new"]);
  assert.equal(manager.getSessionName(), "new");
  assert.equal(manager.getBranch().filter((entry) => entry.customType === RUN_START).length, 1);
  assert.equal(manager.getEntries().filter((entry) => entry.customType === RUN_START).length, 2);
  await assert.rejects(edit("keep"), /最后一轮/);
  assert.equal(await (await edit("none", "new", "another")).completion, "completed");
  assert.deepEqual(history().map((run) => run.prompt), ["another"]);
  assert.equal(SessionManager.open(manager.getSessionFile()).getSessionName(), "another");
});

test("an edit restores the previous branch and files on startup failure, then retries safely", async (t) => {
  const { edit, history, id, store, file, session, manager, cwd } = await setup(t);
  const rejected = t.mock.method(session, "prompt", async () => { throw new Error("preflight failed"); });
  await assert.rejects(edit("undo"), /preflight failed/);
  rejected.mock.restore();
  assert.equal(await readFile(file, "utf8"), "after");
  assert.equal(history()[0].prompt, "old prompt");
  assert.equal(manager.getSessionName(), undefined);
  assert.equal((await store.list(id, cwd)).get("old").changes.state, "applied");
  assert.equal(await (await edit("undo")).completion, "completed");
  assert.equal(await readFile(file, "utf8"), "before");
  assert.equal((await store.list(id, cwd)).get("old").changes.state, "undone");
  assert.deepEqual(history().map((run) => run.prompt), ["new"]);
});

test("editing an undone turn skips file operations and preserves a custom title", async (t) => {
  const { edit, id, store, file, manager, cwd } = await setup(t);
  manager.appendSessionInfo("custom");
  await store.apply(id, cwd, "old", "undo");
  await writeFile(file, "manual");
  const apply = t.mock.method(store, "apply");
  assert.equal(await (await edit("none")).completion, "completed");
  assert.equal(apply.mock.callCount(), 0);
  assert.equal(await readFile(file, "utf8"), "manual");
  assert.equal(manager.getSessionName(), "custom");
});

test("an interrupted run cannot be edited via its follow-up entry or silently skip a missing change set", async (t) => {
  const { manager, edit, history } = await setup(t);
  manager.appendCustomEntry(RUN_START, { runId: "interrupted", requestId: "two" });
  manager.appendMessage({ role: "user", content: "next", timestamp: 3 });
  manager.appendCustomEntry("omnibuddy.run-input", { runId: "interrupted", mode: "followUp", deliveredAt: 4 });
  const extra = manager.appendMessage({ role: "user", content: "later", timestamp: 4 });
  assert.match(history().at(-1).changeWarning, /不完整/);
  await assert.rejects(edit("keep", extra), /最后一轮/);
  await assert.rejects(edit("none", "interrupted"), /不完整/);
  assert.equal(await (await edit("keep", "interrupted")).completion, "completed");
  assert.deepEqual(history().map((run) => run.prompt), ["old prompt", "new"]);
  assert.equal(manager.getSessionName(), undefined);
});

test("an edit combines saved and new attachments without discarding the originals", async (t) => {
  const { session, id: sessionId, cwd, history, store } = await setup(t);
  const db = new DatabaseSync(":memory:");
  const uploads = openAttachmentStore(db, join(cwd, "uploads"), attachmentPolicy, async () => {});
  t.after(() => { uploads.close(); db.close(); });
  const target = { sessionId, cwd };
  const draft = await uploads.controls.reserve(target);
  async function upload(name) {
    const file = await uploads.controls.begin({ ...draft, name, size: 3 });
    await uploads.controls.write({ ...draft, id: file.id, offset: 0, data: "YWJj" });
    return file;
  }
  const original = await upload("original.txt");
  (await uploads.prepare({ ...target, attachments: [original] }, false)).commit();
  const edit = { runId: "old", files: "keep" };
  const discarded = await upload("discarded.txt");
  (await uploads.prepare({ ...target, attachments: [original, discarded], edit }, false)).discard();
  const attachments = [original, await upload("new.txt")];
  const message = { ...target, requestId: "two", prompt: "", attachments, edit };
  const prepared = await uploads.prepare(message, false);
  const handle = await startPiPrompt(session, message, "new", () => false, () => {}, prepared, store);
  await uploads.controls.discard(draft);
  assert.equal(await handle.completion, "completed");
  assert.deepEqual(history()[0].attachments, attachments);
  assert.equal(session.sessionManager.getSessionName(), original.name);
  for (const { id } of attachments) {
    assert.equal(await uploads.controls.read({ ...target, id, offset: 0, end: 3 }), "YWJj");
  }
});
