import type { AppInfo, AppUpdater, ConversationControls, HostPlatform, ModelSettingsCapability, ProjectControls, RemoteHostControls, UiPreferencesControls, WindowControls } from "@omnibuddy/contracts";

declare global {
  interface Window {
    omniBuddy: {
      appName: string;
      platform: HostPlatform;
      getAppInfo(): Promise<AppInfo>;
      preferences: UiPreferencesControls;
      updater: AppUpdater;
      windowControls: WindowControls;
      projects: ProjectControls;
      conversations: ConversationControls;
      modelSettings: ModelSettingsCapability;
      remoteHosts: RemoteHostControls;
    };
  }
}

export {};
