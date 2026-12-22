import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

export const uiPublicDir = fileURLToPath(new URL("./public/", import.meta.url));

// Only the names go into the JS bundle. Both hosts serve the SVGs beside index.html.
export const materialIconNames = readdirSync(new URL("./public/material-icons/", import.meta.url))
  .filter((file) => file.endsWith(".svg"))
  .map((file) => file.slice(0, -4));

// PDF.js looks up these files by their original names at runtime. In particular,
// Chinese PDFs may reference a predefined CMap without embedding it in the file.
export function pdfAssets(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const assets = new Map<string, string>();
  for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    for (const file of readdirSync(join(root, directory))) {
      assets.set("/pdfjs/" + directory + "/" + file, join(root, directory, file));
    }
  }
  return {
    name: "omnibuddy-pdf-assets",
    async generateBundle() {
      await Promise.all([...assets].map(async ([url, path]) => {
        this.emitFile({ type: "asset", fileName: url.slice(1), source: await readFile(path) });
      }));
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = assets.get(request.url?.split("?", 1)[0] ?? "");
        if (!path) return next();
        void readFile(path).then((data) => {
          const type = path.endsWith(".wasm") ? "application/wasm" : path.endsWith(".js") ? "text/javascript" : "application/octet-stream";
          response.setHeader("Content-Type", type);
          response.end(data);
        }, next);
      });
    },
  };
}
