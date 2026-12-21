import { createHash } from "node:crypto";

export const host = "127.0.0.1";
export const port = 5173;
export const devHeader = "X-OmniBuddy-Dev";
// Distinguish checkouts without exposing the local directory in HTTP headers.
export const devId = createHash("sha256").update(import.meta.dirname).digest("hex").slice(0, 16);
