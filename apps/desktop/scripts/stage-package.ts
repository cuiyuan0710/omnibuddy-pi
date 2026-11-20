import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { appConfig } from "../../../app.config.js";

const desktopRoot = join(import.meta.dir, "..");
const distDir = join(desktopRoot, "dist");
const appDir = join(desktopRoot, "release", "app");
const iconPath = join(desktopRoot, "assets", "job-buddy-logo.png");
const icnsPath = join(desktopRoot, "assets", "omnibuddy.icns");

const png = readFileSync(iconPath);
if (png.toString("hex", 0, 8) !== "89504e470d0a1a0a") {
  throw new Error(`Not a PNG file: ${iconPath}`);
}
if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256) {
  throw new Error("The macOS icon source must be 256 × 256 pixels.");
}

// ICNS ic08 embeds the source PNG directly at its native 256 × 256 size.
const icnsChunk = Buffer.alloc(8 + png.length);
icnsChunk.write("ic08", 0, "ascii");
icnsChunk.writeUInt32BE(icnsChunk.length, 4);
png.copy(icnsChunk, 8);
const icns = Buffer.alloc(8 + icnsChunk.length);
icns.write("icns", 0, "ascii");
icns.writeUInt32BE(icns.length, 4);
icnsChunk.copy(icns, 8);
writeFileSync(icnsPath, icns);

rmSync(appDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });
cpSync(distDir, join(appDir, "dist"), { recursive: true });
const ssh2Require = createRequire(import.meta.resolve("ssh2"));
for (const dependency of ["ssh2", "asn1", "bcrypt-pbkdf", "safer-buffer", "tweetnacl"]) {
  const packageJson = ssh2Require.resolve(`${dependency}/package.json`);
  cpSync(dirname(packageJson), join(appDir, "node_modules", dependency), { recursive: true, dereference: true });
}
writeFileSync(
  join(appDir, "package.json"),
  `${JSON.stringify(
    {
      name: "omnibuddy",
      productName: appConfig.displayName,
      version: appConfig.version,
      description: `${appConfig.displayName} desktop application`,
      homepage: appConfig.homepage,
      author: appConfig.maintainer,
      private: true,
      type: "module",
      main: "dist/main/index.mjs",
    },
    null,
    2,
  )}\n`,
);

const runtimeOutputDirectory = join(desktopRoot, "..", "remote-worker", "release");
const runtimeBundleNamePrefix = `omnibuddy-remote-runtime-linux-${process.arch}-`;
const runtimeBundleNameSuffix = `-${appConfig.remoteRuntimeVersion}.tar.gz`;
const runtimeBundlePath = process.env.OMNIBUDDY_REMOTE_RUNTIME_BUNDLE
  ?? (existsSync(runtimeOutputDirectory)
    ? readdirSync(runtimeOutputDirectory)
      .filter((name) => name.startsWith(runtimeBundleNamePrefix) && name.endsWith(runtimeBundleNameSuffix))
      .map((name) => join(runtimeOutputDirectory, name))[0]
    : undefined);
if (!runtimeBundlePath) {
  throw new Error(
    `Missing Linux remote runtime bundle for ${process.arch}. Download omnibuddy-remote-runtime-linux-${process.arch}-${appConfig.remoteRuntimeVersion}.tar.gz and place it in ${runtimeOutputDirectory}.`,
  );
}
if (!existsSync(runtimeBundlePath)) throw new Error(`Remote runtime bundle not found: ${runtimeBundlePath}`);
const runtimeDirectory = join(appDir, "remote-runtime");
mkdirSync(runtimeDirectory, { recursive: true });
const runtimeBundleName = runtimeBundlePath.split(/[\\/]/u).at(-1) ?? "omnibuddy-remote-runtime.tar.gz";
cpSync(runtimeBundlePath, join(runtimeDirectory, runtimeBundleName));
console.log(`Staged remote runtime bundle from ${runtimeBundlePath}.`);

console.log(`Staged ${appConfig.displayName} ${appConfig.version} for Electron packaging.`);
