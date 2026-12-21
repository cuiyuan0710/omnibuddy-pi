import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { appConfig } from "../../app.config.ts";
import { parseCloudOrigin } from "../../packages/contracts/src/cloud-origin.ts";

const [value, mode = "development"] = process.argv.slice(2);
if (!value || !["development", "packaged"].includes(mode)) {
  throw new Error("Usage: bun run cloud:gateway <http(s)://host[:port]> [development|packaged]");
}
const gateway = parseCloudOrigin(value);
const home = join(homedir(), appConfig.userDataDirectories[mode]);
mkdirSync(home, { recursive: true });
const file = join(home, "cloud-gateway.txt");
writeFileSync(file, gateway + "\n", { mode: 0o600 });
console.log(`${file} → ${gateway}，重启 Desktop 后生效。`);
