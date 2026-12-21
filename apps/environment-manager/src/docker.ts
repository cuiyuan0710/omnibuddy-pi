import { isIPv4 } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Docker from "dockerode";
import { environmentNetworks } from "./network.ts";
import { root, sessionRoot, type Storage } from "./storage.ts";
import type { Environment } from "./store.ts";

const owner = "omnibuddy.environment-id";
const generation = "omnibuddy.generation";
const isolation = "omnibuddy.isolation";
const quotaMode = "omnibuddy.quota";
const containerName = (id: string) => `omnibuddy-agent-${id}`;
const memory = 2 * 1024 ** 3;
export const limits = {
  NanoCpus: 2_000_000_000, Memory: memory, MemorySwap: memory,
  ReadonlyRootfs: true, Tmpfs: { "/tmp": "rw,nosuid,nodev,size=256m,mode=1777" },
  LogConfig: { Type: "local", Config: { "max-size": "10m", "max-file": "3" } },
};

// Docker Desktop can report either the Windows or Linux form of a bind source.
function hostPath(path: string) {
  return path.replace(/^([A-Za-z]):[\\/]/, (_, drive: string) =>
    `/run/desktop/mnt/host/${drive.toLowerCase()}/`).replaceAll("\\", "/");
}

/** Run an image-owned Node check without elevating the Agent user. */
export async function runAgentCheck(container: Docker.Container, script: string, ...args: string[]) {
  const exec = await container.exec({
    User: "1000:1000", Cmd: ["node", "--input-type=module", "-e", script, ...args],
  });
  // dockerode returns an HTTP response stream even for a detached exec.
  (await exec.start({ Detach: true })).resume();
  for (let i = 0; i < 50; i++) {
    await delay(100);
    const state = await exec.inspect();
    if (!state.Running) return state.ExitCode;
  }
  throw new Error("Timed out checking Agent");
}

export async function connectDocker(image: string, webOrigin: string, storage: Storage) {
  const docker = new Docker({ socketPath: "/var/run/docker.sock", timeout: 30000 });
  // Bind sources are resolved by the daemon on the host, not inside the manager.
  const manager = await docker.getContainer(hostname()).inspect();
  const mount = manager.Mounts.find((entry) => entry.Destination === root && entry.Type === "bind");
  if (!mount) throw new Error(`Missing host bind mount for ${root}`);
  const source = hostPath(mount.Source);

  const networks = environmentNetworks(docker, manager);

  async function isolatedImage(ref: string) {
    const info = await docker.getImage(ref).inspect().catch((error) => {
      if (error.statusCode !== 404) throw error;
      return undefined;
    });
    return info?.Config.Labels?.[isolation] === "1" && info.Config.Entrypoint?.[0] === "/usr/local/bin/agent-start"
      ? info.Id : undefined;
  }

  async function requireImage(ref: string) {
    const digest = await isolatedImage(ref);
    if (!digest) throw new Error(`Agent 镜像 ${ref} 不存在或不支持网络隔离，请先构建新版镜像。`);
    return digest;
  }

  async function inspect(id: string) {
    const container = docker.getContainer(containerName(id));
    let info: Docker.ContainerInspectInfo;
    try {
      info = await container.inspect();
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return undefined;
      throw error;
    }
    if (info.Config.Labels?.[owner] !== id) throw new Error("Container ownership mismatch");
    const workspace = info.Mounts.find((entry) => entry.Destination === "/workspace");
    const session = info.Mounts.find((entry) => entry.Destination === sessionRoot);
    const expected = networks.name(id);
    const attached = info.NetworkSettings.Networks;
    const config = info.HostConfig;
    const { NanoCpus = 0, Memory = 0, MemorySwap = 0 } = config;
    const policyChanged = info.Config.Labels[isolation] !== "1" || info.Config.Labels[quotaMode] !== storage.mode
      || !workspace || hostPath(workspace.Source) !== join(source, id, "workspace")
      || !session || hostPath(session.Source) !== join(source, id, "session")
      || NanoCpus !== limits.NanoCpus || Memory !== memory || MemorySwap !== memory
      || !config.ReadonlyRootfs || config.Privileged || config.NetworkMode !== expected
      || (info.State.Running && !info.State.Restarting && !attached[expected])
      || Object.keys(attached).some((name) => name !== expected);
    return {
      id: info.Id,
      imageId: info.Image,
      webOrigin: info.Config.Env?.find((entry) => entry.startsWith("WEB_ORIGIN="))?.slice("WEB_ORIGIN=".length),
      running: info.State.Running,
      restarting: info.State.Restarting,
      exitCode: info.State.ExitCode,
      oomKilled: info.State.OOMKilled,
      policyChanged,
      resources: {
        cpu: NanoCpus / 1e9, memoryGiB: Memory / 1024 ** 3,
        swapGiB: (MemorySwap - Memory) / 1024 ** 3, readOnlyRoot: config.ReadonlyRootfs,
        network: config.NetworkMode,
      },
      address: attached[expected]?.IPAddress,
      generation: Number(info.Config.Labels[generation]),
    };
  }

  async function create(env: Environment) {
    const image = await requireImage(env.imageId ?? env.image);
    const origin = env.webOrigin ?? webOrigin;
    const gateway = new URL(origin).hostname;
    const container = await docker.createContainer({
      name: containerName(env.id),
      Image: image,
      Labels: { [owner]: env.id, [generation]: String(env.generation), [quotaMode]: storage.mode },
      Env: [`ENVIRONMENT_ID=${env.id}`, `WEB_ORIGIN=${origin}`, `SESSION_ROOT=${sessionRoot}`,
        `HOME=${sessionRoot}`, `GATEWAY_IPV4=${isIPv4(gateway) ? gateway : ""}`],
      // Only the trusted bootstrap runs as root. It installs the outbound policy
      // before dropping UID, GID and the entire capability bounding set.
      User: "0:0",
      HostConfig: {
        ...limits,
        NetworkMode: networks.name(env.id),
        RestartPolicy: { Name: "unless-stopped" },
        CapDrop: ["ALL"], CapAdd: ["NET_ADMIN", "SETUID", "SETGID", "SETPCAP"],
        SecurityOpt: ["no-new-privileges:true"],
        Mounts: [
          { Type: "bind", Source: join(source, env.id, "session"), Target: sessionRoot },
          { Type: "bind", Source: join(source, env.id, "workspace"), Target: "/workspace" },
        ],
      },
    });
    return container.id;
  }

  // Let the Agent atomically check pending/running work and pause new turns before replacing it.
  async function prepareUpgrade(containerId: string) {
    const code = await runAgentCheck(docker.getContainer(containerId), `
      const response = await fetch("http://127.0.0.1:3100/prepare-upgrade", {
        method: "POST", signal: AbortSignal.timeout(3000),
      });
      process.exit(response.ok ? 0 : response.status === 409 ? 2 : 1);
    `);
    if (code === 0) return "idle";
    if (code === 2) return "busy";
    throw new Error("Could not verify Agent activity, refusing to replace the container");
  }

  return {
    image, webOrigin, inspect, prepareUpgrade, networks, storage, create, requireImage, isolatedImage,
    stats: (containerId: string) => docker.getContainer(containerId).stats({ stream: false }),
    start: async (id: string) => { await docker.getContainer(id).start(); },
    stop: async (id: string) => { await docker.getContainer(id).stop({ t: 12 }); },
    remove: async (id: string) => { await docker.getContainer(id).remove(); },
  };
}

export type Containers = Awaited<ReturnType<typeof connectDocker>>;
