import { cpSync } from "node:fs";
import { dependencies } from "../package.json";
import { parseCloudOrigin } from "@omnibuddy/contracts/cloud-origin";

const gateway = parseCloudOrigin(process.env.OMNIBUDDY_CLOUD_GATEWAY || "http://127.0.0.1:9080");

// Keep runtime packages intact so Pi can resolve its WASM and workers relative to its own modules.
await Bun.build({
  entrypoints: ["./src/main/index.ts"],
  outdir: "./dist/main",
  splitting: true,
  naming: { entry: "[name].mjs", chunk: "[name]-[hash].mjs" },
  target: "node",
  define: { __CLOUD_GATEWAY__: JSON.stringify(gateway) },
  format: "esm",
  external: ["electron", ...Object.keys(dependencies)],
});

cpSync("../../packages/agent-pi/plugins", "./dist/main/plugins", { recursive: true });
cpSync("./assets/job-buddy.ico", "./dist/main/tray.ico");
cpSync("./assets/job-buddy-logo.png", "./dist/main/tray.png");
