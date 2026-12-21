import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { appConfig } from "../../app.config.js";
import { devHeader, devId, host, port } from "./dev-server.js";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}[character]!));

const gateway = process.env.OMNIBUDDY_CLOUD_GATEWAY ?? "http://127.0.0.1:9080";
const proxy = { "/api/environments/": { target: gateway, ws: true, changeOrigin: true } };

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(appConfig.version),
  },
  resolve: {
    // ui 包内部使用 `@/` 别名指向自己的源码。
    alias: {
      "@": fileURLToPath(new URL("../../packages/ui/src/", import.meta.url)),
    },
    // workspace 里 ui 包自带一份 react，避免两个实例导致 hooks 失效。
    dedupe: ["react", "react-dom"],
  },
  plugins: [
    {
      name: "omnibuddy-display-name",
      transformIndexHtml(html) {
        return html.replaceAll("%APP_DISPLAY_NAME%", escapeHtml(appConfig.displayName));
      },
    },
    react(),
    tailwindcss(),
  ],
  server: {
    host,
    port,
    strictPort: true,
    headers: { [devHeader]: devId },
    proxy,
    // Keep runtime mounts (including Pi credentials and session files) outside Vite's file server.
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**",
        "**/deploy/cloud/data/**", "**/apps/data/**", "**/apps/ssh_password", "**/apps/authorized_keys"],
    },
  },
  preview: { host, port, strictPort: true, headers: {}, proxy },
});
