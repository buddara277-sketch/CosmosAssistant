# OpenClaw pilot — acceptance checklist

Current implementation: Gateway client bootstrap only. This is not yet a replacement for Mastra and is not wired to the Cosmos chat UI.

## Gate 0 — local prerequisites

- [ ] Windows 11 native Gateway option is available in Windows Hub on this machine; do not install WSL2 as a fallback without a separate decision.
- [ ] Node.js 24.24.0+ is installed. The existing 24.22.1 is within the supported 24.x line but below the strongly recommended security patch.
- [ ] Confirm free space on C: and D: before installing the Gateway. Use the npm package path, not a monorepo source build.
- [ ] Gateway listens on 127.0.0.1 only.
- [ ] GigaChat proxy remains separate and unchanged.

## Gate 1 — adapter

- [ ] Windows CI installs the exact Gateway client packages.
- [ ] Identity persistence test passes.
- [ ] Gateway handshake succeeds with the Cosmos device identity.
- [ ] First pairing is explicitly approved on the Gateway host.
- [ ] Restart preserves the identity and device token without putting secrets in Git.

## Gate 2 — UI protocol

- [ ] Cosmos UI connects through the official Gateway client adapter.
- [ ] Session list and history recover after reconnect.
- [ ] Chat streaming and final/error events are rendered without mixing debug events into the conversation.
- [ ] Approval prompts are displayed in Cosmos UI; no approval is silently auto-granted.
- [ ] Send retries reuse the original idempotency key and do not duplicate a possibly accepted message.

## Gate 3 — GigaChat

- [ ] Verify the actual local gpt2giga /v1/models response and model identifier.
- [ ] Configure the OpenClaw custom provider against the local proxy.
- [ ] Prove tools_state_id round-trip for one, multiple, parallel, streaming and persisted-history tool calls.
- [ ] Verify failure in native GigaChat v2 tools does not break ordinary /v1 chat.

## Gate 4 — Windows capabilities

- [ ] Pair Windows Node with the minimum required permissions.
- [ ] Screen read is opt-in and observable.
- [ ] Mutating actions pass the Cosmos Bridge confirmation boundary.
- [ ] No arbitrary shell, file write, upload, publish, payment or deletion is silently authorized.
- [ ] Test stop/cancel, timeout, restart and uncertain-result handling.

## Release rule

Do not change the default Cosmos launcher or remove Bridge/Mastra until all gates pass on the target Windows PC and the full source archive is verified.
