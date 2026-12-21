import { CLOUD_HEARTBEAT_MS, type CloudEvent, type CloudFrame } from "@omnibuddy/contracts";

/** The first snapshot establishes identity. Only that socket may deliver subsequent events. */
export function openCloudStream(url: URL, environmentId: string, emit: (event: CloudEvent) => void) {
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let offline = false;
  let delay = 500;

  function close() {
    clearTimeout(timer);
    const previous = socket;
    socket = undefined;
    previous?.close();
  }

  function lost(reason: string) {
    close();
    if (stopped) return;
    timer = setTimeout(listen, Math.round(delay * (0.8 + Math.random() * 0.2)));
    delay = Math.min(delay * 2, 10_000);
    if (!offline) {
      offline = true;
      emit({ type: "offline", reason });
    }
  }

  function listen() {
    if (stopped) return;
    close();
    let current: WebSocket;
    try {
      current = new WebSocket(url);
    } catch {
      lost("无法打开云端事件连接，请检查网关地址。");
      return;
    }
    socket = current;
    let ready = false;
    let lastSeen = 0;
    function checkHeartbeat() {
      if (current !== socket) return;
      const remaining = CLOUD_HEARTBEAT_MS * 3 - (Date.now() - lastSeen);
      if (remaining <= 0) lost("云端长时间没有响应，请检查网络。");
      else timer = setTimeout(checkHeartbeat, remaining);
    }

    timer = setTimeout(() => lost("等待云端环境响应超时。"), 10_000);
    current.onmessage = ({ data }) => {
      if (current !== socket) return;
      let message: CloudFrame;
      try { message = JSON.parse(data); } catch { return lost("云端事件格式无效。"); }
      if (!message || typeof message.type !== "string") return lost("云端事件格式无效。");
      lastSeen = Date.now();
      if (message.type === "snapshot") {
        if (message.info?.environmentId !== environmentId || !message.info.instanceId || !Array.isArray(message.active)) {
          return lost("网关返回的环境信息不匹配。");
        }
        clearTimeout(timer);
        if (message.info.protocol === 2) checkHeartbeat();
        ready = true;
        offline = false;
        delay = 500;
      }
      if (ready && message.type !== "heartbeat") emit(message);
    };
    // Node may report a rejected upgrade with only an error. Ignore late events from old sockets.
    current.onerror = current.onclose = () => {
      if (current !== socket) return;
      lost(ready ? "与云端环境的连接已断开。" : "无法建立事件连接，请检查环境状态和网关的 WebSocket 配置。");
    };
  }

  function networkLost() { lost("当前网络已断开。"); }
  function networkRestored() {
    if (offline) listen();
  }
  globalThis.addEventListener?.("offline", networkLost);
  globalThis.addEventListener?.("online", networkRestored);
  listen();
  return () => {
    stopped = true;
    globalThis.removeEventListener?.("offline", networkLost);
    globalThis.removeEventListener?.("online", networkRestored);
    close();
  };
}
