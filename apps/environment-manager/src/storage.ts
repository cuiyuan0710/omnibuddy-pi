import { execFile } from "node:child_process";
import { chown, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CloudEnvironmentUsage } from "@omnibuddy/contracts";
import type { EnvironmentStore } from "./store.ts";

const exec = promisify(execFile);
export const root = "/data/environments";
export const sessionRoot = "/data/omnibuddy/session";

export class QuotaViolation extends Error {}

export function parseDiskUsage(report: string): CloudEnvironmentUsage["disk"] {
  const match = /^project=\d+ used=(\d+) limit=(\d+)$/.exec(report);
  if (match && Number(match[2]) > 0) return { usedBytes: Number(match[1]), limitBytes: Number(match[2]) };
}

async function quota(...args: string[]) {
  try {
    const { stdout } = await exec("quota-check", args, { timeout: 180000 });
    return stdout.trim();
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim() || String(error);
    const Failure = (error as { code?: number }).code === 2 ? QuotaViolation : Error;
    throw new Failure(`20 GiB 项目配额检查失败。${detail}`);
  }
}

export function environmentStorage(mode: string, store: EnvironmentStore) {
  if (mode !== "required" && mode !== "disabled") throw new Error("Invalid ENVIRONMENT_DISK_QUOTA");
  const required = mode === "required";
  // Reuse the project's existing verification during reconciliation. UI reads
  // never invoke quota-check or walk either of the persistent directories.
  const usage = new Map<string, NonNullable<CloudEnvironmentUsage["disk"]>>();

  async function verify(id: string) {
    if (!required) return "disabled";
    const { projectId } = store.quotaProject(id);
    const report = await quota(join(root, id), String(projectId), "verify");
    const disk = parseDiskUsage(report);
    if (disk) usage.set(id, disk);
    else usage.delete(id);
    return report;
  }

  // Only run after the old process has stopped. The manager owns the parent,
  // the Agent only gets the two child directories as independent bind mounts.
  async function prepare(id: string) {
    const directory = join(root, id);
    for (const name of ["", "session", "workspace"]) {
      const path = join(directory, name);
      await mkdir(path, { recursive: true });
      if (!(await lstat(path)).isDirectory()) throw new Error(`Invalid environment directory ${path}`);
      if (name) await chown(path, 1000, 1000);
    }
    if (!required) return;
    const { projectId, configured } = store.quotaProject(id);
    if (configured) await verify(id);
    else {
      await quota(directory, String(projectId), "apply");
      store.markQuotaConfigured(id);
    }
  }

  async function check() {
    if (required) await quota(root);
  }

  return { mode, prepare, verify, check, diskUsage: (id: string) => usage.get(id), forget: (id: string) => usage.delete(id) };
}
export type Storage = ReturnType<typeof environmentStorage>;
