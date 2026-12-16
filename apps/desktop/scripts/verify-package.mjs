// Run by electron-builder using the packaged Electron in Node mode. Never start the desktop UI.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [staged, version, runtimeVersion] = process.argv.slice(2);
const archive = join(process.resourcesPath, "app.asar");
const piDir = join(process.resourcesPath, "pi-package");
const metadata = JSON.parse(readFileSync(join(archive, "package.json"), "utf8"));
assert.equal(metadata.version, version);
assert.equal(metadata.main, "dist/main/packaged.mjs");

function checkFile(path) {
  const file = statSync(path);
  assert(file.isFile() && file.size > 0, `Empty or invalid file: ${path}`);
}

for (const path of [metadata.main, "dist/main/index.mjs", "dist/preload/index.cjs", "dist/renderer/index.html"]) {
  checkFile(join(archive, path));
}
for (const directory of ["dist", "builtin-skills"]) {
  for (const file of readdirSync(join(staged, directory), { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || file.name === ".gitkeep") continue;
    const source = join(file.parentPath, file.name);
    const path = relative(staged, source);
    assert.equal(statSync(join(archive, path)).size, statSync(source).size, `Incomplete packaged file: ${path}`);
  }
}

// Resolve relative to the archived app, never the build script's workspace dependencies.
const main = pathToFileURL(join(archive, metadata.main));
function packagedModule(name, parent = main) {
  const url = import.meta.resolve(name, parent);
  assert(fileURLToPath(url).startsWith(archive + sep), `${name} resolved outside app.asar: ${url}`);
  return url;
}

delete process.env.PI_PACKAGE_DIR;
await import(main);
assert.equal(process.env.PI_PACKAGE_DIR, piDir);
const sdk = packagedModule("@earendil-works/pi-coding-agent");
const pi = await import(sdk);
assert.equal(pi.getPackageDir(), piDir);
const sdkMetadata = JSON.parse(readFileSync(new URL("../package.json", sdk), "utf8"));
assert.equal(pi.VERSION, sdkMetadata.version, "Pi assets and packaged SDK versions differ");
for (const path of [
  "README.md", "CHANGELOG.md", "docs/codemode.md", "examples/README.md", "schemas/settings.schema.json",
  "dist/modes/interactive/theme/dark.json", "dist/modes/interactive/theme/light.json",
  "dist/modes/interactive/assets/clankolas.png",
  "dist/core/export-html/template.html", "dist/core/export-html/template.css", "dist/core/export-html/template.js",
  "dist/core/export-html/vendor/highlight.min.js", "dist/core/export-html/vendor/marked.min.js",
  "dist/core/export-html/vendor/marked-cjk-friendly.min.js",
]) {
  checkFile(join(piDir, path));
}

const { builtinProviders } = await import(packagedModule("@earendil-works/pi-ai/providers/all"));
assert(builtinProviders().length > 0, "Missing Pi providers");
const { default: ssh2 } = await import(packagedModule("ssh2"));
assert.equal(typeof ssh2.Client, "function");
const photon = await import(packagedModule("@silvia-odwyer/photon-node", sdk));
assert.equal(typeof photon.PhotonImage, "function", "Photon WASM failed to load");

// Exercise the real CodeMode worker and QuickJS WASM with no model, network or tools.
packagedModule("@earendil-works/pi-codemode", sdk);
checkFile(fileURLToPath(packagedModule("quickjs-wasi/quickjs.wasm", sdk)));
let codemode;
pi.createCodemodeExtension()({
  registerTool(tool) { codemode = tool; },
  on() {},
  getAllTools() { return []; },
  getSettings() { return {}; },
});
const result = await codemode.execute("package-check", { code: "return 6 * 7;" });
assert(!result.isError && result.content.some((block) => block.text === "42"), `CodeMode failed: ${JSON.stringify(result)}`);

const bundleName = `omnibuddy-remote-runtime-linux-${process.arch}-${runtimeVersion}.tar.gz`;
const bundle = join(process.resourcesPath, "remote-runtime", bundleName);
const runtime = JSON.parse(execFileSync("tar", ["-xOzf", bundle, "./runtime.json"], {
  encoding: "utf8",
  windowsHide: true,
}));
assert.equal(runtime.name, "omnibuddy-remote-worker");
assert.equal(runtime.version, runtimeVersion);
assert.equal(runtime.platform, "linux");
assert.equal(runtime.architecture, process.arch);
console.log(`Package verification passed (${process.platform}/${process.arch}, Pi ${pi.VERSION}, CodeMode 42, runtime ${runtime.version})`);
