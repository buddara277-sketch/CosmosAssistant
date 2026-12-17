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

- The flag is not part of a tool's JSON schema and is never added to model-generated tool arguments.
- The Bridge accepts the flag only for an explicit protected-tool allowlist.
- If the flag is absent, the Bridge keeps its legacy confirmation behavior unchanged.
- Unapproved calls continue to be blocked by Bridge-side checks.
- Browser-control changes are conservatively routed through Mastra approval to avoid an unhandled second Bridge confirmation.

This removes the split approval path for Mastra-originated calls without changing the catalog or the public route shape. The optional field is backward-compatible.

## Migration sequence

1. Stabilize the existing Mastra ↔ Bridge contract and single-approval hand-off.
2. Add contract checks for catalog shape, required tool names, argument schemas, and execution response envelopes.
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
