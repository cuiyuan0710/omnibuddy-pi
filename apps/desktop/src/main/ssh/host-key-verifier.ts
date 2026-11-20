import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

export interface PendingHostKey {
  key: Buffer;
  fingerprint: string;
  changed: boolean;
}

export class HostKeyVerificationRequiredError extends Error {
  constructor(readonly verification: PendingHostKey) {
    super("SSH 主机密钥需要用户确认。");
    this.name = "HostKeyVerificationRequiredError";
  }
}

export function isHostKeyVerificationRequired(error: unknown): error is HostKeyVerificationRequiredError {
  return error instanceof HostKeyVerificationRequiredError;
}

/** Verify a pinned host key; first use and key changes must be approved out of band. */
export async function verifyHostKeyFile(knownHostsFile: string, hostKeyAlias: string, key: Buffer): Promise<boolean> {
  const keyType = readSshKeyType(key);
  const keyBase64 = key.toString("base64");
  const fingerprint = `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/u, "")}`;
  let knownHosts: string;
  try {
    knownHosts = await readFile(knownHostsFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new HostKeyVerificationRequiredError({ key: Buffer.from(key), fingerprint, changed: false });
  }

  const entries = knownHosts.split(/\r?\n/u).flatMap((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return [];
    const parts = trimmed.split(/\s+/u);
    return parts[0] === hostKeyAlias ? [parts] : [];
  });
  if (entries.length && entries.every((parts) => parts.length === 3 && parts[1] === keyType && parts[2] === keyBase64)) return true;
  if (!knownHosts.trim()) {
    throw new HostKeyVerificationRequiredError({ key: Buffer.from(key), fingerprint, changed: false });
  }
  if (entries.length) {
    throw new HostKeyVerificationRequiredError({ key: Buffer.from(key), fingerprint, changed: true });
  }
  throw new Error("已保存的 SSH 主机指纹文件无法识别，为保护连接已拒绝登录。");
}

export function serializeKnownHostEntry(hostKeyAlias: string, key: Buffer): string {
  return `${hostKeyAlias} ${readSshKeyType(key)} ${key.toString("base64")}\n`;
}

function readSshKeyType(key: Buffer): string {
  if (key.length < 4) throw new Error("远程 SSH 主机返回了无效的密钥。");
  const length = key.readUInt32BE(0);
  if (length === 0 || length > key.length - 4) throw new Error("远程 SSH 主机返回了无效的密钥。");
  return key.subarray(4, 4 + length).toString("ascii");
}
