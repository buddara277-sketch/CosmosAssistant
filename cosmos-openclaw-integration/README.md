# CosmosAssistant — OpenClaw Gateway adapter

This package is the first Windows-side integration slice. It uses the official,
version-pinned OpenClaw Gateway client; it does not vendor the OpenClaw runtime
or replace the Cosmos UI, Windows Bridge, or GigaChat proxy.

## Scope of this commit

- Creates and persists a Cosmos device identity using Ed25519.
- Connects to an OpenClaw Gateway using the official WebSocket client.
- Requests only operator scopes needed for chat, history, and approval UI.
- Persists issued device tokens separately from Git-tracked files.
- Provides a connection/status smoke test.
- Does not yet route Cosmos chat through OpenClaw and does not change the
  existing launcher or Mastra routes.

## Requirements

- Windows 10 20H2+ / Windows 11.
- Node.js 24.16+; 24.24.0+ is strongly recommended by current OpenClaw security guidance.
- A running OpenClaw Gateway reachable on loopback.
- GitHub/npm network access for the first dependency install.

Use npm packages, not a source build of the full OpenClaw monorepo. The latter
has a higher memory/build footprint and is not appropriate for the first pilot
on the target 8 GB PC.

## Setup

1. Copy `.env.example` to `.env` and set `OPENCLAW_GATEWAY_TOKEN` locally.
2. Install dependencies:

   ```powershell
   npm install
   ```

3. Run the connection smoke test:

   ```powershell
   npm start
   ```

4. On first connection, OpenClaw may require device pairing. Review and approve
   the device on the Gateway host using the OpenClaw device approval workflow.
5. The generated identity and device token are stored under
   `workspace/openclaw-state` (or `COSMOS_OPENCLAW_STATE_DIR`).

Do not put the Gateway token, device private key, or issued device token in Git,
chat logs, screenshots, or browser localStorage.

## Current limitations / next gates

- No Cosmos UI route is switched to this adapter yet.
- No GigaChat provider is configured here yet. The OpenClaw provider path must
  be tested for GigaChat v2 `tools_state_id` preservation before enabling it.
- No Windows node commands are approved by this package. Desktop access remains
  disabled until a separate least-privilege node policy and Cosmos confirmation
  integration are tested.
- Chat send/history streaming, reconnect recovery, approval event rendering,
  cancellation, and idempotent retry still need integration tests.
- The Gateway must bind to loopback for the first local pilot. Do not expose
  unauthenticated WebSocket or admin ports to the LAN.

## Upstream

- OpenClaw Gateway client: `@openclaw/gateway-client@2026.12.27` (MIT).
- OpenClaw Gateway protocol: `@openclaw/gateway-protocol@2026.12.27` (MIT).
- The package is a client adapter, not a fork or full copy of OpenClaw.
