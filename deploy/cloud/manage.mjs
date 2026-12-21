import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { appConfig } from "../../app.config.ts";

const directory = fileURLToPath(new URL(".", import.meta.url));
const envFile = new URL(".env", import.meta.url);
const [command, ...args] = process.argv.slice(2);
const flags = [];
if (command === "up" || command === "check") {
  if (args.length > 1 || (args.length && args[0] !== "--disk-quota")) {
    throw new Error(`Usage: node deploy/cloud/manage.mjs ${command} [--disk-quota]`);
  }
  if (args[0] === "--disk-quota") flags.push("-f", "compose.yaml", "-f", "compose.quota.yaml");
}

function compose(...params) {
  const result = spawnSync("docker", ["compose", ...flags, ...params], { cwd: directory, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Copy the stopped development stack as a unit. Keep the original checkout
// and named volume intact, and never merge two profiles or copy a live SQLite file.
function copyLegacyData(home, root, legacy) {
  const id = execFileSync("docker", ["compose", "ps", "-a", "-q", "environment-manager"],
    { cwd: directory, encoding: "utf8" }).trim();
  if (!id) throw new Error("找不到原环境管理容器，请先恢复原管理数据库或指定 ENVIRONMENTS_DIR。");
  const inspect = (field) => execFileSync("docker", ["inspect", "-f", field, id], { encoding: "utf8" }).trim();
  const origin = inspect('{{index .Config.Labels "com.docker.compose.project.working_dir"}}');
  if (resolve(origin) !== resolve(directory)) throw new Error(`请在原开发目录 ${origin} 完成首次迁移。`);
  const agents = execFileSync("docker", ["ps", "-q", "--filter", "label=omnibuddy.environment-id"],
    { encoding: "utf8" }).trim();
  if (inspect("{{.State.Running}}") !== "false" || agents) {
    throw new Error("迁移本地数据前请先结束任务，执行 bun run cloud:down，再运行 bun run cloud:up。");
  }
  const stage = mkdtempSync(join(home, ".cloud-import-"));
  execFileSync("docker", ["cp", id + ":/data/manager", join(stage, "manager")]);
  if (!existsSync(join(stage, "manager", "environments.sqlite"))) throw new Error("未找到原环境管理数据库。");
  cpSync(legacy, join(stage, "environments"), { recursive: true, verbatimSymlinks: true });
  renameSync(stage, root);
  console.log("已复制本地云环境和管理数据库，保留原数据。", root);
}

function configureDevelopmentData() {
  const file = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
  const config = { ...file, ...process.env };
  if (config.ENVIRONMENTS_DIR || config.DATA_ROOT || config.MANAGER_DIR) return;
  const home = join(homedir(), appConfig.userDataDirectories.development);
  const root = join(home, "cloud");
  const legacy = join(directory, "data", "environments");
  mkdirSync(home, { recursive: true });
  if (existsSync(legacy) && !existsSync(join(root, "manager", "environments.sqlite"))) {
    if (existsSync(root)) throw new Error(`迁移目标 ${root} 已存在，请先检查该目录，避免覆盖现有数据。`);
    copyLegacyData(home, root, legacy);
  }
  // Save the same paths for direct docker compose commands and subsequent worktrees.
  const base = root.replaceAll("\\", "/").replaceAll("'", "\\'");
  appendFileSync(envFile, `\nDATA_ROOT='${base}'\nMANAGER_DIR=\${DATA_ROOT}/manager\n`, { mode: 0o600 });
}

function start() {
  if (!existsSync(envFile) && !process.env.APISIX_ADMIN_KEY) {
    writeFileSync(envFile, `APISIX_ADMIN_KEY=${randomBytes(32).toString("hex")}\n`, { flag: "wx", mode: 0o600 });
  }
  configureDevelopmentData();
  compose("--profile", "images", "build", "agent-server", "environment-manager");
  compose("up", "-d", "--wait", "--wait-timeout", "120", "environment-manager");
}

function manager(...params) {
  compose("exec", "-T", "environment-manager", "node", "src/cli.ts", ...params);
}

switch (command) {
  case "up":
    start();
    break;
  case "check":
    start();
    manager("check");
    break;
  case "env":
    manager(...args);
    break;
  case "down":
    manager("stop-all");
    compose("stop");
    break;
  default:
    throw new Error("Usage: node deploy/cloud/manage.mjs up | check | env <action> | down");
}
