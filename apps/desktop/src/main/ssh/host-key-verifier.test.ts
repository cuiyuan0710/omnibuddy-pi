import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  isHostKeyVerificationRequired,
  serializeKnownHostEntry,
  verifyHostKeyFile,
} from "./host-key-verifier.js";

let directory = "";

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "omnibuddy-ssh-host-key-"));
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createHostKey(seed: number): Buffer {
  const algorithm = Buffer.from("ssh-ed25519", "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(algorithm.length);
  const publicKey = Buffer.alloc(32, seed);
  return Buffer.concat([length, algorithm, publicKey]);
}

test("requires explicit approval on first use and exposes a SHA-256 fingerprint", async () => {
  const key = createHostKey(1);
  const knownHostsFile = join(directory, `${randomUUID()}.known_hosts`);
  let result: unknown;
  try {
    await verifyHostKeyFile(knownHostsFile, "host-1", key);
  } catch (error) {
    result = error;
  }

  assert.equal(isHostKeyVerificationRequired(result), true);
  if (!isHostKeyVerificationRequired(result)) throw new Error("Expected host-key approval request");
  assert.equal(result.verification.changed, false);
  assert.equal(result.verification.fingerprint, `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/u, "")}`);
  await assert.rejects(readFile(knownHostsFile, "utf8"), { code: "ENOENT" });
});

test("accepts only a matching pinned host key", async () => {
  const key = createHostKey(2);
  const knownHostsFile = join(directory, `${randomUUID()}.known_hosts`);
  await writeFile(knownHostsFile, serializeKnownHostEntry("host-1", key), { mode: 0o600 });

  assert.equal(await verifyHostKeyFile(knownHostsFile, "host-1", key), true);
});

test("requires explicit approval when a pinned host key changes", async () => {
  const knownHostsFile = join(directory, `${randomUUID()}.known_hosts`);
  await writeFile(knownHostsFile, serializeKnownHostEntry("host-1", createHostKey(3)), { mode: 0o600 });
  let result: unknown;
  try {
    await verifyHostKeyFile(knownHostsFile, "host-1", createHostKey(4));
  } catch (error) {
    result = error;
  }

  assert.equal(isHostKeyVerificationRequired(result), true);
  if (!isHostKeyVerificationRequired(result)) throw new Error("Expected changed host-key approval request");
  assert.equal(result.verification.changed, true);
});
