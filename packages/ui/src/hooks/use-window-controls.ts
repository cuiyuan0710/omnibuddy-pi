import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  resolveWindowChrome,
  type HostPlatform,
  type WindowControls,
  type WindowState,
} from "@omnibuddy/contracts";

export function useDevToolsAvailable(controls?: WindowControls) {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!controls) return;
    let active = true;
    void controls.canOpenDevTools().then((value) => {
      if (active) setAvailable(value);
    }).catch(() => {
      if (active) setAvailable(false);
    });
    return () => { active = false; };
  }, [controls]);
  return available;
}

/** Subscribe to Desktop's window state without making UI its owner. */
export function useWindowControls(controls?: WindowControls, platform?: HostPlatform) {
  // 首帧先按平台配置推算留白，避免等待 IPC 期间标题栏横向跳动。
  const [state, setState] = useState<WindowState>(() => ({
    maximized: false,
    chrome: resolveWindowChrome({ platform }),
  }));
  const devToolsAvailable = useDevToolsAvailable(controls);

  useEffect(() => {
    if (!controls) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = controls.subscribe((next) => {
      receivedUpdate = true;
      if (active) setState(next);
    });
    void controls.getState().then((initial) => {
      if (active && !receivedUpdate) setState(initial);
    }).catch(() => {
      if (active) toast.error("无法读取窗口状态");
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controls]);

  async function run(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch {
      toast.error("窗口操作失败，请重试");
    }
  }

  if (!controls) return undefined;
  return {
    maximized: state.maximized,
    windowChrome: state.chrome,
    devToolsAvailable,
    minimize: () => run(() => controls.minimize()),
    toggleMaximize: () => run(() => controls.toggleMaximize()),
    toggleDevTools: () => run(() => controls.toggleDevTools()),
    reload: () => run(() => controls.reload()),
    zoomIn: () => run(() => controls.zoomIn()),
    zoomOut: () => run(() => controls.zoomOut()),
    resetZoom: () => run(() => controls.resetZoom()),
    close: () => run(() => controls.close()),
  };
}
