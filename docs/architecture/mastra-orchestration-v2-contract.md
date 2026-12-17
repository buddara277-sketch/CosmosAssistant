# Mastra orchestration v2 — compatibility contract

This document is a guardrail for the agent-runtime refactor. The existing connection and tool invocation path is the compatibility boundary and must remain operational throughout the migration.

## Non-negotiable invariants

1. The Windows Bridge remains the source of truth for the allow-listed local tool catalog and execution.
2. Tool names, descriptions, JSON parameter schemas, and execution semantics remain defined by `LOCAL_FUNCTIONS` in `windows-bridge/server.js`.
3. Mastra discovers tools through `GET /api/agent/tools` and executes them through `POST /api/agent/tools/execute`. Do not replace these routes or silently rename tools.
4. The existing UI-to-Mastra contract remains:
   - `POST /api/chat`: `{ conversationId, message, attachments }`
   - `POST /api/approval`: `{ approvalId, approved }`
   - `GET /api/history?conversationId=...`
5. The existing GigaChat Proxy endpoint, model configuration, API key handling, and history format are preserved during the first orchestration phase. No direct-provider migration is bundled with browser execution changes.
6. Existing Windows Bridge routes and legacy confirmation endpoints remain available for non-Mastra callers.

## Approval hand-off

Mastra's `requireToolApproval` is the approval authority for calls made by the Mastra agent. Once a user approves a suspended call, Mastra forwards an out-of-band `approvedByOrchestrator: true` flag to the existing Bridge execute route.

- Mastra marks its requests with the out-of-band `orchestrated: true` field; after approval it additionally sends `approvedByOrchestrator: true`.
- Neither field is part of a tool's JSON schema or model-generated tool arguments.
- The Bridge accepts the approval flag only for an explicit protected-tool allowlist.
- For orchestrated calls, a stricter Bridge-side confirmation check is returned as a structured error to Mastra instead of creating a second Bridge confirmation. The agent must stop and ask the user; it must not retry the action.
- Calls without `orchestrated: true` retain the legacy Bridge confirmation behavior unchanged.
- Browser-control changes are conservatively routed through Mastra approval to avoid an unhandled second Bridge confirmation.

This removes the split approval path for Mastra-originated calls without changing the catalog or the public route shape. The optional field is backward-compatible.

## Migration sequence

1. Stabilize the existing Mastra ↔ Bridge contract and single-approval hand-off.
2. Add and run contract checks for required catalog names, approval hand-off metadata, and the legacy non-Mastra confirmation path; extend these checks to full parameter-schema and response-envelope snapshots.
3. Improve task lifecycle, idempotency, timeout classification, and recovery without changing tool interfaces.
4. Add direct HTTP search/fetch as preferred read-only web tools; keep browser execution as fallback for JavaScript, authenticated, and interactive sites.
5. Evaluate Playwright as a separate browser executor behind the existing tool adapter. Do not replace CDP until parity tests pass.
6. Only after these gates pass, consider any GigaChat transport changes. The model provider must remain replaceable without changing tool contracts.

## Release gates

- `GET /api/agent/tools` returns the same tool names and parameter schemas as before the refactor.
- Existing Mastra chat, history, attachment, and approval routes remain unchanged.
- Safe navigation and read-only browser tools do not ask for approval.
- A protected action produces one Mastra approval, executes once after approval, and does not create a second Bridge confirmation.
- Rejected or expired approvals do not execute.
- A failed or timed-out browser operation is not reported as successful without checking the actual page state.
- No changes are made to `main` as part of this branch.


## Cutover acceptance test

The migration is not considered complete based on installation, startup, or syntax checks alone. The acceptance criterion is one successful real tool round-trip on the target local stack:

- Mastra API: `http://127.0.0.1:8091`
- Windows Bridge: `http://127.0.0.1:47821`
- GigaChat Proxy: `http://127.0.0.1:8090`

After replacing the files and starting the stack, run from `cosmos-mastra-bridge-integration`:

```powershell
npm run smoke-test
```

The test authenticates with the existing local Bridge access token, checks `GET /health` (Mastra, Bridge, Proxy), then sends a unique `POST /api/chat` request instructing the agent to call the read-only `search_pc_files` tool exactly once. It then verifies the Mastra journal contains a successful `tool_success` event with the expected tool and arguments, and that the Bridge returned the structured search result.

A PASS proves the live path `Mastra API → Mastra Agent → Windows Bridge → Mastra result`. A health response, a process starting, a syntax check, or a tool catalog response alone does not satisfy this acceptance criterion. The test performs no file writes, browser clicks, uploads, or external sends.
