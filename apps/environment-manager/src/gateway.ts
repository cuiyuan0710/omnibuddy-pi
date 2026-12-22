import type { CloudEnvironmentInfo } from "@omnibuddy/contracts";

interface ServiceEntry {
  Service: { ID: string; Address: string; Port: number };
}

export class GatewayUnavailable extends Error {}

// During a Compose upgrade the manager can start before APISIX or Consul accepts connections.
async function serviceRequest(service: string, url: string, init: RequestInit) {
  try {
    return await fetch(url, init);
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    const reason = code ?? (error instanceof Error ? error.message : String(error));
    throw new GatewayUnavailable(`${service} ${init.method ?? "GET"} ${new URL(url).pathname}: ${reason}`, { cause: error });
  }
}

export function createGateway(consul: string, admin: string, gateway: string, key: string) {
  async function route(id: string, config?: object) {
    const method = config ? "PUT" : "DELETE";
    const response = await serviceRequest("APISIX", `${admin}/apisix/admin/routes/${id}`, {
      method,
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify(config),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      throw new Error(`APISIX ${method} ${id}: HTTP ${response.status} ${await response.text()}`);
    }
    await response.body?.cancel();
  }

  // The deployment health check also restores this shared route after an etcd reset.
  async function ensureUsageRoute() {
    const response = await serviceRequest("APISIX", `${admin}/apisix/admin/routes/cloud-usage`, {
      headers: { "X-API-KEY": key }, signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    if (response.status !== 404) return response.ok;
    await route("cloud-usage", {
      uri: "/api/environments/usage/*",
      methods: ["GET"],
      upstream: { type: "roundrobin", nodes: { "environment-manager:3201": 1 }, retries: 0 },
    });
    return true;
  }

  // Only the manager writes the service catalog. Never trust a runtime to
  // supply a service name, address, URL, or another environment's instance ID.
  async function updateService(path: string, service?: object) {
    const response = await serviceRequest("Consul", `${consul}/v1/agent/service/${path}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(service), signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
    if (!response.ok && !(response.status === 404 && !service)) {
      throw new Error(`Consul ${path}: HTTP ${response.status}`);
    }
  }

  async function discover(id: string, address: string) {
    const response = await fetch(`http://${address}:3100/api/environments/${id}/info`, {
      signal: AbortSignal.timeout(2500), redirect: "error",
    }).catch(() => undefined);
    if (!response?.ok) {
      await response?.body?.cancel();
      return undefined;
    }
    const info = await response.json() as CloudEnvironmentInfo;
    if (info.environmentId !== id || typeof info.instanceId !== "string"
      || !info.instanceId.startsWith(id + "-") || !/^[0-9a-f-]{36}$/.test(info.instanceId.slice(id.length + 1))) {
      throw new Error("Agent identity mismatch");
    }
    return info.instanceId;
  }

  async function healthyInstance(id: string, address: string) {
    const instance = await discover(id, address);
    if (!instance) return undefined;
    const response = await serviceRequest("Consul", `${consul}/v1/health/service/${id}?passing=true`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`Consul health: HTTP ${response.status}`);
    const entries = await response.json() as ServiceEntry[];
    const service = entries.length === 1 ? entries[0].Service : undefined;
    if (service?.Address === address && service.Port === 3100 && service.ID === instance) {
      return service.ID;
    }
    // Re-registering on each pass would continually reset a pending health check.
    const current = await serviceRequest("Consul", `${consul}/v1/agent/service/${instance}`, { signal: AbortSignal.timeout(3000) });
    if (!current.ok && current.status !== 404) throw new Error(`Consul service: HTTP ${current.status}`);
    const registered = current.ok ? await current.json() as ServiceEntry["Service"] : undefined;
    if (!current.ok) await current.body?.cancel();
    if (registered?.Address !== address || registered.Port !== 3100) {
      await updateService("register", {
        ID: instance, Name: id, Address: address, Port: 3100,
        Check: {
          HTTP: `http://${address}:3100/health?instance=${instance}`,
          Interval: "5s", Timeout: "2s", DisableRedirects: true, DeregisterCriticalServiceAfter: "2m",
        },
      });
    }
    return undefined;
  }

  async function deregister(id: string) {
    const response = await serviceRequest("Consul", `${consul}/v1/health/service/${id}`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`Consul health: HTTP ${response.status}`);
    for (const { Service } of await response.json() as ServiceEntry[]) {
      if (Service.ID.startsWith(id + "-")) await updateService(`deregister/${encodeURIComponent(Service.ID)}`);
    }
  }

  async function isRouted(id: string, instanceId: string, origin?: string) {
    const response = await serviceRequest("APISIX", `${gateway}/api/environments/${id}/info`, {
      headers: origin ? { Origin: origin } : undefined,
      signal: AbortSignal.timeout(3000),
    });
    if (response.status === 403 && origin) {
      await response.body?.cancel();
      throw new Error(`Agent rejected WEB_ORIGIN ${origin}`);
    }
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const info = await response.json() as CloudEnvironmentInfo;
    return info.environmentId === id && info.instanceId === instanceId;
  }

  return {
    healthyInstance,
    deregister,
    isRouted,
    publish: (id: string) => route(id, {
      uri: `/api/environments/${id}/*`,
      enable_websocket: true,
      upstream: { type: "roundrobin", service_name: id, discovery_type: "consul", retries: 0 },
    }),
    unpublish: (id: string) => route(id),
    async check() {
      const [ready, leader] = await Promise.all([
        ensureUsageRoute(),
        serviceRequest("Consul", `${consul}/v1/status/leader`, { signal: AbortSignal.timeout(2000) }),
      ]);
      return ready && leader.ok && Boolean(await leader.json());
    },
  };
}

export type Gateway = ReturnType<typeof createGateway>;
