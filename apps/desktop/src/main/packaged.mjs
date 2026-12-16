import { join } from "node:path";

// The SDK reads package metadata during ESM initialization, before the main module body runs.
process.env.PI_PACKAGE_DIR = join(process.resourcesPath, "pi-package");

// The packaging check also loads this entry in Electron's headless Node mode.
if (process.type === "browser") {
  await import("./index.mjs");
}
