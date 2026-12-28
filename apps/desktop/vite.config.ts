import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { appConfig } from "../../app.config.js";
import { materialIconNames, pdfAssets, uiPublicDir } from "../../packages/ui/vite-assets.js";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '\"': "&quot;",
  "'": "&#39;",
}[character]!));

export default defineConfig({
  publicDir: uiPublicDir,
  define: {
    __APP_VERSION__: JSON.stringify(appConfig.version),
    __MATERIAL_ICON_NAMES__: JSON.stringify(materialIconNames),
  },
  root: fileURLToPath(new URL("./src/renderer/", import.meta.url)),
  base: "./",
  optimizeDeps: { exclude: ["@extend-ai/react-xlsx"] },
  worker: { format: "es" },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../../packages/ui/src/", import.meta.url)),
    },
  },
  plugins: [
    {
      name: "omnibuddy-display-name",
      transformIndexHtml(html) {
        return html.replaceAll("%APP_DISPLAY_NAME%", escapeHtml(appConfig.displayName));
      },
    },
    react(),
    pdfAssets(),
    tailwindcss(),
  ],
  build: {
    outDir: fileURLToPath(new URL("./dist/renderer/", import.meta.url)),
    emptyOutDir: true,
  },
});
