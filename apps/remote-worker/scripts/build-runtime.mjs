import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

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
  await cp(join(root, "..", "..", "packages", "contracts", "src", "prompt.ts"), join(staging, "prompt.ts"));
  await cp(join(root, "..", "..", "packages", "project-store", "src", "attachments.ts"), join(staging, "attachments.ts"));
  await cp(join(root, "..", "..", "packages", "project-store", "src", "index.ts"), join(staging, "project-store.ts"));
  await cp(join(root, "..", "..", "packages", "project-store", "src", "workspace-files.ts"), join(staging, "workspace-files.ts"));
  await cp(join(root, "..", "..", "packages", "agent-pi", "src", "transcript.ts"), join(staging, "transcript.ts"));
  await cp(join(root, "..", "..", "packages", "agent-pi", "src", "session-files.ts"), join(staging, "session-files.ts"));
  await cp(join(root, "..", "..", "packages", "agent-pi", "src", "session-fork.ts"), join(staging, "session-fork.ts"));
  await cp(join(root, "..", "..", "packages", "agent-pi", "src", "prompt-queue.ts"), join(staging, "prompt-queue.ts"));
  await cp(join(root, "..", "..", "packages", "turn-changes", "src"), join(staging, "turn-changes"), { recursive: true });
  await cp(join(root, "..", "..", "packages", "agent-pi", "resources.mjs"), join(staging, "resources.mjs"));
  await cp(join(root, "..", "..", "packages", "agent-pi", "plugins"), join(staging, "plugins"), { recursive: true });
  await cp(join(root, "..", "..", "packages", "agent-pi", "src", "narration.ts"), join(staging, "src", "narration.ts"));
  await cp(join(root, "..", "..", "packages", "agent-pi", "builtin-skills"), join(staging, "builtin-skills"), { recursive: true });
  await cp(join(root, "..", "..", "packages", "agent-pi", "model-settings.mjs"), join(staging, "model-settings.mjs"));
  await cp(join(root, "package.json"), join(staging, "package.json"));
  await writeFile(join(staging, "runtime.json"), `${JSON.stringify({
    name: "omnibuddy-remote-worker",
    version,
    protocolVersion: 14,
    platform: "linux",
    architecture: nodeArch,
    nodeVersion,
  }, null, 2)}\n`);
  // Ship the official Linux Node.js binary so an empty SSH container only
  // needs a POSIX shell and tar. The package can be built on Windows for
  // either supported server architecture.
  const nodeArchivePath = await downloadNode();
  await mkdir(join(staging, "node"), { recursive: true });
  await execFileAsync("tar", [
    "-xJf",
    nodeArchivePath,
    "--strip-components=1",
    "-C",
    join(staging, "node"),
    `node-${nodeVersion}-linux-${nodeArch}/bin/node`,
  ]);
  await mkdir(join(staging, "bin"), { recursive: true });
  await writeFile(join(staging, "bin", "omnibuddy-worker"), `#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nstate_dir="\${OMNIBUDDY_STATE_DIR:-\$HOME/.omnibuddy}"\nexport OMNIBUDDY_WORKER_VERSION='${version.replace(/'/g, "'\\''")}'\nexport OMNIBUDDY_WORKSPACE_ROOT="\${OMNIBUDDY_WORKSPACE_ROOT:-\$state_dir/workspaces}"\nexport OMNIBUDDY_AGENT_DIR="\${OMNIBUDDY_AGENT_DIR:-\$state_dir/agent}"\nmkdir -p "$OMNIBUDDY_WORKSPACE_ROOT" "$OMNIBUDDY_AGENT_DIR"\nexec "$base/node/bin/node" "$base/worker.mjs" "$@"\n`, { mode: 0o755 });
  const npmArguments = ["install", "--omit=dev", "--no-audit", "--no-fund"];
  const npmCliPath = process.env.npm_execpath
    ?? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  await execFileAsync(
    process.platform === "win32" ? process.execPath : "npm",
    process.platform === "win32" ? [npmCliPath, ...npmArguments] : npmArguments,
    { cwd: staging, env: { ...process.env, npm_config_platform: "linux", npm_config_arch: nodeArch } },
  );
  await execFileAsync("tar", ["-czf", archive, "-C", staging, "."]);
  if (process.platform === "win32") await restoreExecutableModes(archive);
  console.log(`Built ${archive}`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}

async function restoreExecutableModes(archivePath) {
  const compressed = await readFile(archivePath);
  const tar = gunzipSync(compressed);
  const expectedModes = new Map([
    ["bin/omnibuddy-worker", 0o755],
    ["node/bin/node", 0o755],
  ]);
  const found = new Set();

  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/su, "");
    const name = field(0, 100);
    const prefix = field(345, 155);
    const path = prefix ? `${prefix}/${name}` : name;
    const mode = expectedModes.get(path.replace(/^\.\//u, ""));
    const sizeText = field(124, 12).trim();
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0;

    if (mode !== undefined) {
      header.write(mode.toString(8).padStart(7, "0") + String.fromCharCode(0), 100, "ascii");
      header.fill(0x20, 148, 156);
      let checksum = 0;
      for (const byte of header) checksum += byte;
      header.write(checksum.toString(8).padStart(6, "0"), 148, "ascii");
      header[154] = 0;
      header[155] = 0x20;
      found.add(path.replace(/^\.\//u, ""));
    }

    offset += 512 + Math.ceil(size / 512) * 512;
  }

  const missing = [...expectedModes.keys()].filter((path) => !found.has(path));
  if (missing.length) throw new Error(`Unable to mark runtime files executable in the archive: ${missing.join(", ")}`);
  await writeFile(archivePath, gzipSync(tar));
}
