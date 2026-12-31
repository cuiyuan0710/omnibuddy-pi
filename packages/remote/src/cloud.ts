import {
  CLOUD_METHODS, isCloudEnvironmentId, isCloudMethod, isCloudRead, newCloudRequestId,
  type TurnPrompt, type CloudApi, type CloudConnection, type CloudEnvironmentInfo, type CloudEnvironmentUsage, type CloudEvent,
  type CloudHost, type CloudWriteRequest, type ModelSettingsTarget,
} from "@omnibuddy/contracts";
import { createRemoteAgentTransport } from "./index.js";
import { openCloudStream } from "./cloud-stream.js";

class TemporaryFailure extends Error {}

function responseError(status: number, reason?: string) {
  switch (status) {
    case 401: return new Error("云端访问凭证无效，请重新连接环境。");
    case 403: return new Error("云端拒绝访问，请检查访问权限及 WEB_ORIGIN 是否与网页地址一致。");
    case 404: return new Error("未找到云端环境，请检查环境 ID，或确认环境已启动。");
    case 413: return new Error("请求内容过大，请缩短消息或配置后重试。");
    case 429: return new Error("云端请求过于频繁，请稍后重试。");
    case 408: case 504: return new TemporaryFailure("云端响应超时，请稍后重试。");
    case 502: case 503: return new TemporaryFailure("云端环境暂时不可用，可能正在启动或升级。");
    default: return new Error(reason || `云端请求失败（状态码 ${status}）。`);
  }
}

/** A connection is scoped to a single managed environment for its entire lifetime. */
export function createCloudConnection(gateway: string, environmentId: string): CloudConnection {
  if (!isCloudEnvironmentId(environmentId)) throw new Error("请输入以 env- 开头的官方环境 ID。");
  const baseUrl = new URL("api/environments/", gateway.replace(/\/?$/, "/"));
  const transport = createRemoteAgentTransport({ baseUrl: new URL(`${environmentId}/`, baseUrl) });
  const usage = createRemoteAgentTransport({ baseUrl: new URL("usage/", baseUrl) });
  const eventsUrl = new URL(`${environmentId}/events`, baseUrl);
  eventsUrl.protocol = baseUrl.protocol === "https:" ? "wss:" : "ws:";
  const listeners = new Set<(event: CloudEvent) => void>();
  let release: (() => void) | undefined;
  let current: CloudEnvironmentInfo | undefined;
  let generation = 0;

  async function read(path: string, init: RequestInit, retry: boolean, source = transport) {
    const started = generation;
    for (let attempt = 0; ; attempt++) {
      const signal = AbortSignal.timeout(path === "conversations/compact" ? 300_000 : init.method === "POST" ? 60_000 : 8000);
      try {
        const response = await source.request(path, { ...init, redirect: "error", cache: "no-store", signal });
        const body = await response.json().catch(() => undefined);
        // An older Agent returns this JSON for unknown methods. A missing gateway route is a different 404.
        if (response.status === 404 && body?.error === "Not found") {
          if (path.startsWith("attachments/")) throw new Error("请升级该环境的云端 Agent 后再上传附件。");
          if (path.startsWith("files/")) throw new Error("当前云端 Agent 不支持文件浏览，请升级该环境的 Agent 后重试。");
          if (path === "conversations/fork") throw new Error("请升级该环境的云端 Agent 后再从回复新建对话。");
          if (path === "conversations/compact") throw new Error("当前云端 Agent 不支持上下文压缩，请升级该环境的 Agent 后重试。");
          if (path === "conversations/updateQueue") throw new Error("当前云端 Agent 不支持消息队列，请升级该环境的 Agent 后重试。");
        }
        if (!response.ok) throw responseError(response.status, typeof body?.error === "string" ? body.error : undefined);
        if (!body || typeof body !== "object") throw new TemporaryFailure("网关没有返回完整的云端响应。");
        return body;
      } catch (reason) {
        const error = signal.aborted ? new TemporaryFailure("云端响应超时，请检查网络或环境状态。")
          : reason instanceof TypeError ? new TemporaryFailure("无法连接官方云端网关，请检查网络和网关地址。")
          : reason;
        if (!(error instanceof TemporaryFailure) || !retry || attempt > 0) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (started !== generation) throw error;
      }
    }
  }

  return {
    async info() {
      const info: CloudEnvironmentInfo = await read("info", {}, true);
      if (info.environmentId !== environmentId || !info.instanceId) throw new Error("网关返回的环境信息不匹配。");
      return info;
    },
    async getUsage() {
      const result: CloudEnvironmentUsage = await read(environmentId, {}, false, usage);
      if (result.environmentId !== environmentId || !result.cpu || !result.memory) {
        throw new Error("网关返回的资源用量与当前环境不匹配。");
      }
      return result;
    },
    async request(group, method, args) {
      if (!isCloudMethod(group, method) || !Array.isArray(args)) throw new Error("不支持此云端操作。");
      const readonly = isCloudRead(group, method);
      if (!readonly && !current) throw new Error("云端连接尚未恢复，请连接后再操作。");
      const protectedWrite = !readonly && current?.protocol === 2;
      const turn = group === "conversations" && (method === "startTurn" || method === "updateQueue");
      const message = turn ? args[method === "updateQueue" ? 1 : 0] as TurnPrompt & { requestId?: string } : undefined;
      if (message?.edit && !current?.editLastTurn) {
        throw new Error("当前云端 Agent 不支持编辑重发，请升级后重试。");
      }
      if (message?.attachments?.length && !current?.promptAttachments) {
        throw new Error("当前云端 Agent 不支持附件，请升级该环境的 Agent 后重试。");
      }
      // A legacy Agent rejects the envelope instead of accidentally replaying a write on rollback.
      const payload = protectedWrite
        ? { requestId: message?.requestId ?? newCloudRequestId(), args } satisfies CloudWriteRequest
        : args;
      try {
        const reply = await read(`${group}/${method}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
        }, readonly || protectedWrite);
        return reply.result;
      } catch (error) {
        if (!readonly && error instanceof TemporaryFailure) {
          throw new Error(`${error.message}操作结果尚未确认，请先核对云端状态，避免重复提交。`);
        }
        throw error;
      }
    },
    subscribe(handler) {
      listeners.add(handler);
      if (listeners.size === 1) {
        release = openCloudStream(eventsUrl, environmentId, (message) => {
          if (message.type === "snapshot") current = message.info;
          if (message.type === "offline") current = undefined;
          for (const listener of listeners) listener(message);
        });
      }
      return () => {
        listeners.delete(handler);
        if (listeners.size) return;
        generation++;
        current = undefined;
        release?.();
        release = undefined;
      };
    },
  };
}

/** Share a single event stream between the conversation view and the navigation lists. */
export async function connectCloudHost(environmentId: string, connection: CloudConnection): Promise<CloudHost> {
  const info = await connection.info();
  if (info.environmentId !== environmentId) throw new Error("云端环境 ID 不匹配。");
  const listeners = new Set<(message: CloudEvent) => void>();
  let release: (() => void) | undefined;
  function dispatch(message: CloudEvent) {
    for (const listener of listeners) listener(message);
  }
  function subscribe(handler: (message: CloudEvent) => void) {
    listeners.add(handler);
    release ??= connection.subscribe(dispatch);
    return () => {
      listeners.delete(handler);
      if (listeners.size === 0) {
        release?.();
        release = undefined;
      }
    };
  }
  function methods<K extends keyof CloudApi>(group: K): CloudApi[K] {
    return Object.fromEntries(CLOUD_METHODS[group].map((key) => [
      key, (...args: unknown[]) => connection.request(group, key, args),
    ])) as CloudApi[K];
  }
  function forEnvironment<T>(controls: T) {
    return { forTarget(target: ModelSettingsTarget): T {
      if (target.kind === "remote") throw new Error("SSH 主机仅可在桌面本机模式中使用。");
      return controls;
    } };
  }
  return {
    cloud: {
      environmentId,
      getUsage: () => connection.getUsage(),
      reconnect() {
        if (!listeners.size) return;
        release?.();
        release = connection.subscribe(dispatch);
      },
      subscribe: (handler) => subscribe((message) => {
        if (message.type !== "conversation") handler(message);
      }),
    },
    attachments: methods("attachments"),
    projects: methods("projects"),
    files: methods("files"),
    conversations: {
      ...methods("conversations"),
      subscribe: (handler) => subscribe((message) => {
        if (message.type === "conversation") handler(message.event);
      }),
    },
    modelSettings: forEnvironment(methods("models")),
    resourceSettings: forEnvironment(methods("resources")),
  };
}
