import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const version = process.env.OMNIBUDDY_WORKER_VERSION ?? packageJson.version;
const requestedNodeVersion = process.env.OMNIBUDDY_NODE_VERSION ?? "22.19.0";
const nodeVersion = requestedNodeVersion.startsWith("v") ? requestedNodeVersion : `v${requestedNodeVersion}`;
const requestedArch = process.env.OMNIBUDDY_RUNTIME_ARCH ?? process.arch;
const nodeArch = requestedArch === "x64" || requestedArch === "amd64"
  ? "x64"
  : requestedArch === "arm64" || requestedArch === "aarch64"
    ? "arm64"
    : undefined;
if (!nodeArch) {
  throw new Error(`Unsupported Linux runtime architecture: ${requestedArch}. Use x64 or arm64.`);
}
const outputDirectory = resolve(process.env.OMNIBUDDY_RUNTIME_OUTPUT ?? join(root, "release"));
const temporaryRoot = await mkdtemp(join(process.env.TMPDIR ?? process.env.TEMP ?? "/tmp", "omnibuddy-runtime-"));
const staging = join(temporaryRoot, "runtime");
const archive = join(outputDirectory, `omnibuddy-remote-runtime-linux-${nodeArch}-${version}.tar.gz`);

async function downloadNode() {
  const nodeArchiveName = `node-${nodeVersion}-linux-${nodeArch}.tar.xz`;
  const url = `https://nodejs.org/dist/${nodeVersion}/${nodeArchiveName}`;
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Unable to download ${url}: HTTP ${response.status}`);
  }
  const archivePath = join(temporaryRoot, nodeArchiveName);
  await writeFile(archivePath, Buffer.from(await response.arrayBuffer()));
  return archivePath;
}

try {
  await mkdir(staging, { recursive: true });
  await mkdir(outputDirectory, { recursive: true });
  await cp(join(root, "worker.mjs"), join(staging, "worker.mjs"));
  await cp(join(root, "package.json"), join(staging, "package.json"));
  await writeFile(join(staging, "runtime.json"), `${JSON.stringify({
    name: "omnibuddy-remote-worker",
    version,
    protocolVersion: 1,
    platform: "linux",
    architecture: nodeArch,
    nodeVersion,
  }, null, 2)}\n`);
  // Ship the official Linux Node.js binary so an empty SSH container only
  // needs a POSIX shell and tar. The package can be built on Windows for
  // either supported server architecture.
  const nodeArchivePath = await downloadNode();
  await mkdir(join(staging, "node"), { recursive: true });
  await execFileAsync("tar", ["-xJf", nodeArchivePath, "--strip-components=1", "-C", join(staging, "node")]);
  await mkdir(join(staging, "bin"), { recursive: true });
  await writeFile(join(staging, "bin", "omnibuddy-worker"), `#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nstate_dir="\${OMNIBUDDY_STATE_DIR:-\$HOME/.omnibuddy}"\nexport OMNIBUDDY_WORKER_VERSION='${version.replace(/'/g, "'\\''")}'\nexport OMNIBUDDY_WORKSPACE_ROOT="\${OMNIBUDDY_WORKSPACE_ROOT:-\$state_dir/workspaces}"\nexport OMNIBUDDY_AGENT_DIR="\${OMNIBUDDY_AGENT_DIR:-\$state_dir/agent}"\nmkdir -p "$OMNIBUDDY_WORKSPACE_ROOT" "$OMNIBUDDY_AGENT_DIR"\nexec "$base/node/bin/node" "$base/worker.mjs" "$@"\n`, { mode: 0o755 });
  await execFileAsync(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: staging,
    env: { ...process.env, npm_config_platform: "linux", npm_config_arch: nodeArch },
  });
  await execFileAsync("tar", ["-czf", archive, "-C", staging, "."]);
  console.log(`Built ${archive}`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
