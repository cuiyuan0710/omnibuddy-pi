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
const WEB_UI_DEFAULTS = { ...DEFAULT_UI_PREFERENCES, showConversationTabs: false };

function loadPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFERENCES_KEY);
    return normalizeUiPreferences(raw ? JSON.parse(raw) : null, WEB_UI_DEFAULTS);
  } catch {
    return { ...WEB_UI_DEFAULTS };
  }
}

/**
 * 浏览器宿主的运行时适配。
 *
 * 浏览器默认隐藏会话标签栏，界面偏好保存在当前浏览器。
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
        const next = normalizeUiPreferences({ ...loadPreferences(), ...patch }, WEB_UI_DEFAULTS);
        localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, ...next }));
      },
    },
  };
}
