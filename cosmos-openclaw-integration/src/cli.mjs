import { createCosmosGatewayClient } from "./gateway.mjs";

const gateway = createCosmosGatewayClient({
  onEvent(event) {
    if (process.env.COSMOS_OPENCLAW_DEBUG === "1") {
      process.stdout.write(JSON.stringify({ event: event.event }) + "\n");
    }
  },
  onConnectError(error) {
    process.stderr.write("OpenClaw Gateway connection error: " + error.message + "\n");
  }
});

try {
  const hello = await gateway.connect();
  const status = await gateway.request("status", {});
  process.stdout.write(JSON.stringify({
    ok: true,
    protocol: hello.protocol,
    gateway: hello.server?.version || null,
    status: status?.ok ?? true
  }, null, 2) + "\n");
} catch (error) {
  process.stderr.write("OpenClaw Gateway unavailable: " + error.message + "\n");
  process.exitCode = 1;
} finally {
  gateway.stop();
}
