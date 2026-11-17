import type { AppInfo, AppUpdater, ConversationControls, HostPlatform, ProjectControls, RemoteHostControls, WindowControls } from "@omnibuddy/contracts";

declare global {
  interface Window {
    omniBuddy: {
      appName: string;
      platform: HostPlatform;
      getAppInfo(): Promise<AppInfo>;
      updater: AppUpdater;
      windowControls: WindowControls;
      projects: ProjectControls;
      conversations: ConversationControls;
      remoteHosts: RemoteHostControls;
    };
  }
}

export {};
