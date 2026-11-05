import { listPiBuiltinProviders } from "../packages/agent-pi/src/providers.ts";
import { createRemoteBuiltinProviderClient } from "../packages/remote/src/index.ts";

const client = createRemoteBuiltinProviderClient({
  baseUrl: process.env.GATEWAY_URL ?? "http://127.0.0.1:8080",
  token: process.env.GATEWAY_TOKEN ?? "dev123",
});

const providers = await client.getBuiltinProviders();
const expected = listPiBuiltinProviders();
if (JSON.stringify(providers) !== JSON.stringify(expected)) {
  throw new Error("The Gateway response does not match Pi's built-in provider IDs.");
}
process.stdout.write(`${JSON.stringify(providers, null, 2)}\n`);
process.stdout.write(`Received ${providers.length} Pi built-in providers through Gateway.\n`);
