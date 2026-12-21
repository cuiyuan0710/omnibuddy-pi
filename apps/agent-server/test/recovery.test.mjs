import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readPiRuns, RUN_START } from "../../../packages/agent-pi/src/transcript.ts";
import { createRequestLedger, RequestConflict } from "../src/requests.ts";

test("same write shares its result, even after reopening the ledger, and never stores the input", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const execute = createRequestLedger(db);
  const input = { requestId: "a".repeat(32), args: [{ prompt: "private message" }] };
  const path = "conversations/startTurn";
  let calls = 0;
  const start = async () => ({ runId: String(++calls) });
  const [a, b] = await Promise.all([execute(path, input, start), execute(path, input, start)]);
  assert.deepEqual(a, b);
  const reopened = createRequestLedger(db);
  assert.deepEqual(await reopened(path, input, start), a);
  await assert.rejects(reopened(path, { ...input, args: [] }, start), RequestConflict);
  await assert.rejects(reopened("conversations/create", input, start), RequestConflict);
  assert.equal(calls, 1);
  assert.doesNotMatch(JSON.stringify(db.prepare("SELECT * FROM cloud_requests").all()), /private message/);
});

test("a previous process may have executed a write before losing its acknowledgement", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const input = { requestId: "b".repeat(32), args: [] };
  const operation = Promise.withResolvers();
  const pending = createRequestLedger(db)("conversations/create", input, () => operation.promise);
  const reopened = createRequestLedger(db);
  await assert.rejects(reopened("conversations/create", input, () => assert.fail("replayed")), RequestConflict);
  operation.resolve({ id: "only-once" });
  await pending;
});

test("Pi restores a cut-off tool call with its original IDs and leaves the next completed turn intact", () => {
  const start = (runId) => ({ type: "custom", customType: RUN_START, data: { runId, requestId: "req-" + runId } });
  const message = (role, content) => ({
    type: "message", timestamp: new Date(1000).toISOString(),
    message: { role, content, timestamp: 1000, stopReason: "stop" },
  });
  const [cut, completed] = readPiRuns([
    start("one"), message("user", "first"),
    message("assistant", [{ type: "toolCall", id: "call", name: "read", arguments: {} }]),
    start("two"), message("user", "next"), message("assistant", "done"),
    { type: "custom", customType: "omnibuddy.run-end", timestamp: new Date(2000).toISOString(),
      data: { runId: "two", status: "completed" } },
  ]);
  assert.equal(cut.status, "interrupted");
  assert.equal(cut.id, "one");
  assert.equal(cut.requestId, "req-one");
  assert.equal(cut.steps[0].parts[0].status, "interrupted");
  assert.equal(completed.status, "completed");
  assert.equal(completed.requestId, "req-two");
});
