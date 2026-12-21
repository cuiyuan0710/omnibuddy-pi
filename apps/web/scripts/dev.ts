import { $ } from "bun";
import { devHeader, devId, host, port } from "../dev-server.js";

// Vite can replace the active server's dependency cache before it checks strictPort.
const url = `http://${host}:${port}/`;
const existing = await fetch(url, {
  method: "HEAD",
  redirect: "manual",
  signal: AbortSignal.timeout(2000),
}).catch((error) => {
  if (error.code === "ConnectionRefused" || error.code === "ECONNREFUSED") return undefined;
  console.error(`无法确认 ${url} 上的服务，请检查端口占用后重试。`, error.message);
  process.exit(1);
});

if (!existing) {
  const result = await $`vite ${process.argv.slice(2)}`.nothrow();
  process.exitCode = result.exitCode;
} else if (existing.ok && existing.headers.get(devHeader) === devId) {
  console.log(`OmniBuddy Web 已在运行，请直接打开 ${url}`);
} else {
  console.error(`端口 ${port} 已被其他服务占用，请释放该端口后重新运行 bun run dev:web。`);
  process.exitCode = 1;
}
