import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { openTurnChangeStore } from "@omnibuddy/turn-changes";
import { PiRunTranscript, readPiRuns, startPiPrompt, trackedFileTools } from "../src/transcript.ts";

test("Pi tools report per-call diffs live and restore the merged run from a separate index", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "omnibuddy-session-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cwd = join(home, "project");
  await mkdir(cwd);
  const manager = SessionManager.create(cwd, join(home, "sessions", "a".repeat(64)));
  const { session } = await createAgentSession({
    sessionManager: manager, cwd, agentDir: home, customTools: trackedFileTools(manager),
  });
  t.after(() => session.dispose());
  const store = openTurnChangeStore(home);
  const run = new PiRunTranscript("run", { prompt: "test" });
  const file = join(cwd, "example.ts");
  await writeFile(file, "first\noriginal\n");
  let emit;
  function send(message) {
    manager.appendMessage(message);
    emit({ type: "message_end", message });
  }
  // Drive the SDK tools without a provider or model request.
  const host = {
    sessionManager: manager, sessionId: manager.getSessionId(), sessionFile: manager.getSessionFile(),
    subscribe(fn) { emit = fn; return () => {}; },
    async bindExtensions() {},
    getContextUsage() { return null; },
    async prompt() {
      send({ role: "user", content: "test", timestamp: 1 });
      const edit = { path: "example.ts", edits: [{ oldText: "original", newText: "second" }] };
      const write = { path: "example.ts", content: "first\nreplaced\n" };
      send({ role: "assistant", stopReason: "toolUse", timestamp: 2, content: [
        { type: "toolCall", id: "one", name: "edit", arguments: edit },
        { type: "toolCall", id: "two", name: "codemode", arguments: {} },
      ] });
      const result = await session.getToolDefinition("edit").execute("one", edit);
      assert.match(result.details.patch, /-original/);
      emit({ type: "tool_execution_end", toolName: "edit", toolCallId: "one", result });
      assert.equal(run.run.steps[0].parts[0].change.deletions, 1);
      send({ role: "toolResult", toolCallId: "one", toolName: "edit", ...result });
      emit({ type: "tool_execution_start", toolName: "write", toolCallId: "two/0", parentToolCallId: "two", args: write });
      const nested = await session.getToolDefinition("write").execute("two/0", write);
      emit({ type: "tool_execution_end", toolName: "write", toolCallId: "two/0", result: nested, parentToolCallId: "two" });
      send({ role: "toolResult", toolCallId: "two", toolName: "codemode", content: [],
        nestedCalls: { calls: [{ id: "two/0", name: "write", status: "ok" }] } });
      send({ role: "assistant", stopReason: "stop", timestamp: 3, content: [{ type: "text", text: "done" }] });
    },
  };
  const { completion } = await startPiPrompt(host, { prompt: "test" }, "run", () => false, (event) => run.accept(event), undefined, store);
  assert.equal(await completion, "completed");
  const id = manager.getSessionId();
  const history = readPiRuns(SessionManager.open(manager.getSessionFile()).getBranch(), await store.list(id, cwd));
  assert.deepEqual(history[0].changes, run.run.changes);
  assert.equal(history[0].steps[0].parts[1].children[0].change.additions, 1);
  assert.equal(history[0].changes.files.length, 1);
  assert.doesNotMatch(JSON.stringify(await store.read(id, cwd, "run")), /second/);
  assert.match(JSON.stringify(await store.read(id, cwd, "run", "two/0")), /-second/);
  await store.apply(id, cwd, "run", "undo");
  assert.equal(await readFile(file, "utf8"), "first\noriginal\n");
});
