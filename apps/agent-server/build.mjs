import { cp } from "node:fs/promises";

// Bundle workspace code only. Pi resolves native dependencies and workers relative to its package.
await Bun.build({
  entrypoints: ["./src/index.ts"],
  outdir: "./dist",
  naming: "[name].mjs",
  target: "node",
  format: "esm",
  external: ["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "ws"],
});
for (const name of ["plugins", "builtin-skills"]) {
  await cp(`../../packages/agent-pi/${name}`, `dist/${name}`, { recursive: true });
}
