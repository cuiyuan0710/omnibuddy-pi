import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appConfig } from "../../app.config.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = join(root, "out/cloud");
mkdirSync(output, { recursive: true });
execFileSync("bun", ["run", "--cwd", "apps/web", "build"], { cwd: root, stdio: "inherit" });

const stage = mkdtempSync(join(output, ".package-"));
const hash = createHash("sha256");
function copy(path, dest = "payload/" + path) {
  const source = join(root, path);
  const stat = lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error("Unexpected link in release: " + path);
  if (stat.isDirectory()) {
    mkdirSync(join(stage, dest), { recursive: true });
    for (const name of readdirSync(source).sort()) {
      if (/^(node_modules|\.git|\.env(?:\..*)?|\.npmrc|data)$|\.(bak|pem|key|p12|pfx|sqlite|tar\.gz)$/i.test(name)) continue;
      copy(path + "/" + name, dest + "/" + name);
    }
    return;
  }
  const file = join(stage, dest);
  mkdirSync(dirname(file), { recursive: true });
  const bytes = path.endsWith(".sh") || path.endsWith(".nft") || path.endsWith(".env.example")
    ? Buffer.from(readFileSync(source, "utf8").replaceAll("\r\n", "\n"))
    : readFileSync(source);
  writeFileSync(file, bytes);
  hash.update(dest).update("\0").update(String(bytes.length)).update("\0").update(bytes);
}

try {
  // Include only Docker build inputs. Never archive a checkout, server .env or mounted data.
  const workspace = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const path of [
    ".dockerignore", "package.json", "bun.lock", "tsconfig.base.json", "patches",
    ...workspace.workspaces.map((name) => name + "/package.json"),
    "apps/agent-server/Dockerfile", "apps/agent-server/build.mjs", "apps/agent-server/src",
    "apps/agent-server/isolation", "apps/environment-manager/quota.c",
    "apps/environment-manager/Dockerfile", "apps/environment-manager/src", "apps/web/dist",
    "packages/contracts/src", "packages/domain/src", "packages/project-store/src",
    "packages/agent-runtime/src", "packages/agent-pi/src", "packages/turn-changes/src",
    "packages/agent-pi/model-settings.mjs", "packages/agent-pi/resources.mjs",
    "packages/agent-pi/plugins", "packages/agent-pi/builtin-skills",
    "deploy/cloud/compose.yaml", "deploy/cloud/compose.quota.yaml", "deploy/cloud/web", "deploy/cloud/apisix/config.yaml",
  ]) copy(path);
  if (!existsSync(join(stage, "payload/apps/web/dist/index.html"))) throw new Error("Missing Web build");
  copy("deploy/cloud/deploy.sh", "deploy.sh");
  chmodSync(join(stage, "deploy.sh"), 0o755);
  copy("deploy/cloud/.env.example", "deploy/cloud/.env.example");
  copy("deploy/cloud/README.md", "deploy/cloud/README.md");
  const version = appConfig.version + "-" + hash.digest("hex").slice(0, 12);
  mkdirSync(join(stage, "releases"));
  renameSync(join(stage, "payload"), join(stage, "releases", version));
  writeFileSync(join(stage, "deploy/cloud/VERSION"), version + "\n");
  const name = "omnibuddy-cloud-" + version + ".tar.gz";
  execFileSync("tar", ["-czf", name, "deploy.sh", "deploy", "releases"], { cwd: stage, stdio: "inherit" });
  renameSync(join(stage, name), join(output, name));
  console.log("Cloud package:", join(output, name));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
