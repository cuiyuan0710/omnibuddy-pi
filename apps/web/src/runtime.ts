import {
  DEFAULT_UI_PREFERENCES,
  normalizeUiPreferences,
  parseUiPreferencesPatch,
  type UiPreferences,
  type UiRuntime,
} from "@omnibuddy/contracts";
import { connectCloudHost, createCloudConnection } from "@omnibuddy/remote";
import { appConfig } from "../../../app.config.js";

const PREFERENCES_KEY = "omnibuddy.ui-preferences.v1";
const ENVIRONMENT_KEY = "omnibuddy.cloud-environment";

function loadPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFERENCES_KEY);
    return raw ? normalizeUiPreferences(JSON.parse(raw) as unknown) : { ...DEFAULT_UI_PREFERENCES };
  } catch {
    return { ...DEFAULT_UI_PREFERENCES };
  }
}

/**
 * 浏览器宿主的运行时适配。
 *
 * 浏览器没有窗口 chrome（标题栏整行不渲染）或本地目录权限；偏好保存在当前浏览器。
 */
export function createWebRuntime(): UiRuntime {
  let initialId: string | undefined;
  try { initialId = localStorage.getItem(ENVIRONMENT_KEY) ?? undefined; } catch { /* Storage is optional. */ }
  return {
    appName: appConfig.displayName,
    environments: {
      initialId,
      async connect(id) {
        const connection = createCloudConnection(location.origin, id);
        const host = await connectCloudHost(id, connection);
        host.files.openMedia = async (scope, path, { version }) => {
          const streamId = await connection.request("files", "prepareMedia", [scope, path, version]);
          if (typeof streamId !== "string" || !/^[a-f0-9-]{36}$/.test(streamId)) throw new Error("无法打开媒体，请刷新重试");
          const url = new URL("/api/environments/" + id + "/media/" + streamId, location.origin).href;
          return { url, release() { void fetch(url, { method: "DELETE", keepalive: true }).catch(() => {}); } };
        };
        try { localStorage.setItem(ENVIRONMENT_KEY, id); } catch { /* Private browsing. */ }
        return host;
      },
      forget() {
        try { localStorage.removeItem(ENVIRONMENT_KEY); } catch { /* Private browsing. */ }
      },
    },
    getAppInfo: async () => ({
      name: appConfig.displayName,
      version: __APP_VERSION__,
      platform: "web",
      updateSupported: false,
    }),
    preferences: {
      load: async () => loadPreferences(),
      save: async (input) => {
        const patch = parseUiPreferencesPatch(input);
        const next = normalizeUiPreferences({ ...loadPreferences(), ...patch });
        localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, ...next }));
      },
    },
  };
}
