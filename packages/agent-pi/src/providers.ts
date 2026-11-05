import { getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import type { BuiltinProvider } from "@omnibuddy/contracts";

/** Return Pi's generated built-in provider IDs without filtering or reshaping. */
export function listPiBuiltinProviders(): BuiltinProvider[] {
  return getBuiltinProviders();
}
