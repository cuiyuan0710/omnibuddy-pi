import type { AgentResourceSettingsCapability, AppInfo, AppUpdater, ConversationControls, HostPlatform, ModelSettingsCapability, ProjectControls, RemoteHostControls, UiPreferencesControls, WindowControls } from "@omnibuddy/contracts";

declare global {
  interface Window {
    omniBuddy: {
      environments: import("@omnibuddy/contracts").EnvironmentAccess;
      appName: string;
      platform: HostPlatform;
      getAppInfo(): Promise<AppInfo>;
      preferences: UiPreferencesControls;
      updater: AppUpdater;
      windowControls: WindowControls;
      projects: ProjectControls;
      files: import("@omnibuddy/contracts").WorkspaceFileControls;
      attachments: import("@omnibuddy/contracts").AttachmentControls;
      conversations: ConversationControls;
      modelSettings: ModelSettingsCapability;
      resourceSettings: AgentResourceSettingsCapability;
      remoteHosts: RemoteHostControls;
    };
  }
}

export {};
