import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { PiRunTranscript, readPiRuns, startPiPrompt } from "../src/transcript.ts";

async function start(t, prepare) {
  const cwd = await mkdtemp(join(tmpdir(), "omnibuddy-queue-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const provider = fauxProvider();
  const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null });
  modelRuntime.registerNativeProvider(provider.provider);
  const manager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({
    cwd, agentDir: cwd, sessionManager: manager, modelRuntime, model: provider.getModel(), tools: ["ls"],
  });
  t.after(() => session.dispose());
  const first = Promise.withResolvers();
  const ready = Promise.withResolvers();
  provider.setResponses([
    () => { ready.resolve(); return first.promise; },
    fauxAssistantMessage("guided"), fauxAssistantMessage("promoted"), fauxAssistantMessage("followed up"),
  ]);
  const message = { prompt: "first", requestId: "original" };
  const transcript = new PiRunTranscript("run", message);
  const handle = await startPiPrompt(session, message, "run", () => false, (event) => transcript.accept(event),
    undefined, undefined, prepare);
  await Promise.race([ready.promise, handle.completion.then((status) => assert.fail("early completion: " + status))]);
  return { ...handle, session, manager, first, run: transcript.run };
}

test("Pi delivers steering before follow-ups, edits by ID and replays the same run", async (t) => {
  const file = { id: "cade3a17-4e55-40da-860a-9ad2012da9fa", name: "notes.txt", size: 12 };
  let commits = 0, discards = 0;
  const { first, updateQueue, completion, run, manager } = await start(t, async () => ({
    files: [{ ...file, path: "/uploads/notes.txt" }], commit() { commits++; }, discard() { discards++; },
  }));
  await updateQueue({ action: "enqueue", requestId: "later", mode: "followUp", prompt: "later", attachments: [file] });
  for (const [requestId, mode, prompt] of [
    ["drop", "followUp", "same"], ["move", "followUp", "same"], ["now", "steer", "now"],
  ]) await updateQueue({ action: "enqueue", requestId, mode, prompt });
  await updateQueue({ action: "remove", messageId: "drop" });
  await updateQueue({ action: "steer", messageId: "move" });
  assert.deepEqual(run.queue.map((item) => item.requestId), ["now", "move", "later"]);
  first.resolve(fauxAssistantMessage(fauxToolCall("ls", {}), { stopReason: "toolUse" }));
  assert.equal(await completion, "completed");
  assert.equal(run.prompt, "first");
  assert.equal(commits, 1);
  assert.equal(discards, 0);
  assert.deepEqual(run.inputs[2].attachments, [file]);
  assert.deepEqual(run.inputs.map((m) => [m.prompt, m.mode, m.requestId, m.afterSteps]), [
    ["now", "steer", "now", 1], ["same", "steer", "move", 2], ["later", "followUp", "later", 3],
  ]);
  assert.deepEqual(run.queue, []);
  const history = readPiRuns(manager.getBranch());
  assert.equal(history.length, 1);
  assert.equal(history[0].id, "run");
  assert.equal(history[0].requestId, "original");
  assert.deepEqual(history[0].inputs, run.inputs);
  assert.equal(history[0].steps.length, 4);
});

test("stopping a run clears undelivered messages from the SDK", async (t) => {
  const { first, session, updateQueue, completion, manager } = await start(t);
  await updateQueue({ action: "enqueue", requestId: "queued", mode: "followUp", prompt: "later" });
  const stopped = session.abort();
  first.resolve(fauxAssistantMessage("cancel"));
  await stopped;
  assert.equal(await completion, "cancelled");
  assert.equal(session.agent.hasQueuedMessages(), false);
  assert.equal(readPiRuns(manager.getBranch())[0].inputs, undefined);
});
