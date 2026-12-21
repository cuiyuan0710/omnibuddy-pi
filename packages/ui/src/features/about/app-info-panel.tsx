import { useEffect, useState } from "react";
import { toast } from "sonner";

import type { AppInfo, AppUpdater, AppUpdateState, UiRuntime } from "@omnibuddy/contracts";
import { SettingRow } from "@/components/app/settings/setting-row";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

const PLATFORM_NAMES: Record<string, string> = {
  win32: "Windows",
  darwin: "macOS",
  linux: "Linux",
  web: "Web",
};

type AppInfoState =
  | { status: "loading" }
  | { status: "ready"; value: AppInfo }
  | { status: "error" };

export function AppInfoPanel({ runtime }: { runtime: UiRuntime }) {
  const [state, setState] = useState<AppInfoState>({ status: "loading" });
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let active = true;
    void runtime.getAppInfo().then(
      (value) => {
        if (active) setState({ status: "ready", value });
      },
      () => {
        if (!active) return;
        setState({ status: "error" });
        toast.error("读取应用信息失败");
      },
    );
    return () => {
      active = false;
    };
  }, [retryCount, runtime]);

  return (
    <section
      aria-label={`关于 ${runtime.appName}`}
      className="min-w-0 flex-1 space-y-6 overflow-y-auto px-4 py-1 sm:px-6 sm:py-1.5"
    >
      <SettingRow title="应用名称" description={runtime.appName} />
      {state.status === "loading" && (
        <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner aria-hidden="true" />
          正在读取应用信息…
        </div>
      )}
      {state.status === "error" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setState({ status: "loading" });
            setRetryCount((count) => count + 1);
          }}
        >
          重新读取应用信息
        </Button>
      )}
      {state.status === "ready" && (
        <>
          <SettingRow title="当前版本" description={`v${state.value.version}`} />
          <SettingRow title="运行平台" description={PLATFORM_NAMES[state.value.platform] ?? state.value.platform} />
          {state.value.updateSupported && runtime.updater && (
            <AppUpdateRow updater={runtime.updater} />
          )}
        </>
      )}
    </section>
  );
}

function showUpdateError() {
  toast.error("应用更新失败，请稍后重试", { id: "app-update-error" });
}

function AppUpdateRow({ updater }: { updater: AppUpdater }) {
  const [state, setState] = useState<AppUpdateState>();

  useEffect(() => {
    let active = true;
    void updater.getState().then(
      (value) => { if (active) setState((current) => current ?? value); },
      () => { if (active) toast.error("读取更新状态失败"); },
    );
    const unsubscribe = updater.subscribe((value) => {
      if (value.phase === "error") showUpdateError();
      setState(value);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [updater]);

  if (!state) return null;
  return (
    <SettingRow title="应用更新" description={<span role="status">{updateStatusText(state)}</span>}>
      {state.phase === "downloading" ? (
        <progress
          className="h-2 w-48 max-w-full accent-primary"
          aria-label="更新下载进度"
          max={100}
          value={state.percent ?? 0}
        />
      ) : state.phase === "downloaded" ? (
        <Button type="button" size="sm" onClick={() => void updater.installUpdate().catch(showUpdateError)}>
          重启并安装
        </Button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state.phase === "checking" || state.phase === "unsupported"}
            onClick={() => void updater.checkForUpdates().catch(showUpdateError)}
          >
            检查更新
          </Button>
          {state.phase === "available" && (
            <Button type="button" size="sm" onClick={() => void updater.downloadUpdate().catch(showUpdateError)}>
              下载更新
            </Button>
          )}
        </div>
      )}
    </SettingRow>
  );
}

function updateStatusText(state: AppUpdateState): string {
  switch (state.phase) {
    case "idle":
    case "error": return "启动时会自动检查更新";
    case "checking": return "正在检查更新…";
    case "available": return `发现新版本 ${state.availableVersion ?? ""}`;
    case "downloading": return `正在下载更新 ${state.percent ?? 0}%`;
    case "downloaded": return `版本 ${state.availableVersion ?? ""} 已下载，重启后安装`;
    case "not-available": return "当前已是最新版本";
    case "unsupported": return "此安装方式暂不支持应用内更新";
  }
}
