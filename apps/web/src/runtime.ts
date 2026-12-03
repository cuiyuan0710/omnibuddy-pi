import {
  DEFAULT_UI_PREFERENCES,
  normalizeUiPreferences,
  parseUiPreferencesPatch,
  type UiPreferences,
  type UiRuntime,
} from "@omnibuddy/contracts";
import { appConfig } from "../../../app.config.js";

const PREFERENCES_KEY = "omnibuddy.ui-preferences.v1";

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
  return {
    appName: appConfig.displayName,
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
