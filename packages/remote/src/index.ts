export { createCloudConnection, connectCloudHost } from "./cloud.js";

export interface RemoteAgentTransportOptions {
  /** Gateway API origin or a base URL ending in a path prefix. */
  baseUrl: string | URL;
  /** Optional request headers. Avoid long-lived secrets in browser builds. */
  headers?: HeadersInit;
  /** Use "include" when the Gateway authenticates with cross-origin cookies. */
  credentials?: RequestCredentials;
  /** Injectable fetch implementation for host integration. */
  fetch?: typeof globalThis.fetch;
}

export interface RemoteAgentTransport {
  request(path: string, init?: RequestInit): Promise<Response>;
}

/** Creates a browser- and Node-compatible HTTP transport for the Gateway. */
export function createRemoteAgentTransport(
  options: RemoteAgentTransportOptions,
): RemoteAgentTransport {
  const baseUrl = new URL(options.baseUrl);
  if (!baseUrl.pathname.endsWith("/")) {
    baseUrl.pathname += "/";
  }

  const fetchRequest = options.fetch ?? globalThis.fetch;
  if (typeof fetchRequest !== "function") {
    throw new Error("A fetch implementation is required for the remote Agent transport.");
  }

  return {
    request(path, init = {}) {
      const requestUrl = new URL(path.replace(/^\/+/, ""), baseUrl);
      if (requestUrl.origin !== baseUrl.origin || !requestUrl.pathname.startsWith(baseUrl.pathname)) {
        throw new TypeError("Remote Agent paths must stay under the configured Gateway base URL.");
      }

      const headers = new Headers(options.headers);
      new Headers(init.headers).forEach((value, name) => headers.set(name, value));

      return fetchRequest(requestUrl, {
        ...init,
        headers,
        credentials: init.credentials ?? options.credentials ?? "same-origin",
      });
    },
  };
}
