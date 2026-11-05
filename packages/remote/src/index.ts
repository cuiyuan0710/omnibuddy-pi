import type { BuiltinProvider, BuiltinProviderCatalog } from "@omnibuddy/contracts";
import { piBuiltinProvidersPath } from "@omnibuddy/contracts/pi-provider";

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

export interface RemoteBuiltinProviderClientOptions extends RemoteAgentTransportOptions {
  /** Gateway bearer token. Kept in the host, never hard-coded in browser code. */
  token: string;
}

/** A client for the provider-catalog proof of concept's single operation. */
export function createRemoteBuiltinProviderClient(
  options: RemoteBuiltinProviderClientOptions,
): BuiltinProviderCatalog {
  const headers = new Headers(options.headers);
  headers.set("authorization", `Bearer ${options.token}`);
  const transport = createRemoteAgentTransport({ ...options, headers });

  return {
    async getBuiltinProviders(): Promise<BuiltinProvider[]> {
      const response = await transport.request(piBuiltinProvidersPath);
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(
          `Gateway returned ${response.status}${detail ? `: ${detail}` : ""}`,
        );
      }
      return await response.json() as BuiltinProvider[];
    },
  };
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
