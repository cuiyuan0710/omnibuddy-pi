import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initializeShellPreferences, Root } from "@omnibuddy/ui";
import "@omnibuddy/ui/styles.css";

import { createWebRuntime } from "./runtime";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing root element");
}

const runtime = createWebRuntime();
void initializeShellPreferences(runtime.preferences).then(() => {
  createRoot(rootElement).render(
    <StrictMode>
      <Root runtime={runtime} />
    </StrictMode>,
  );
});
