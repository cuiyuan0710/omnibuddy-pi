import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Root } from "@omnibuddy/ui";
import type { UiRuntime } from "@omnibuddy/contracts";
import "@omnibuddy/ui/styles.css";
import { initializeShellPreferences } from "@omnibuddy/ui";

const runtime: UiRuntime = {
  appName: window.omniBuddy.appName,
  environments: window.omniBuddy.environments,
  getAppInfo: () => window.omniBuddy.getAppInfo(),
  preferences: window.omniBuddy.preferences,
  updater: window.omniBuddy.updater,
  windowControls: window.omniBuddy.windowControls,
  platform: window.omniBuddy.platform,
  projects: window.omniBuddy.projects,
  files: window.omniBuddy.files,
  attachments: window.omniBuddy.attachments,
  conversations: window.omniBuddy.conversations,
  modelSettings: window.omniBuddy.modelSettings,
  resourceSettings: window.omniBuddy.resourceSettings,
  remoteHosts: window.omniBuddy.remoteHosts,
};

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing root element");
}

void initializeShellPreferences(runtime.preferences).then(() => {
  createRoot(rootElement).render(
    <StrictMode>
      <Root runtime={runtime} />
    </StrictMode>,
  );
});
