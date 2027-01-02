# Cosmos AISH Windows Host

This directory is reserved for the native Windows host adapter that will connect the existing CosmosAssistant web UI to the AISH headless agent engine.

## Scope

- Windows-native process execution (PowerShell, Python, cancellation and process-tree supervision).
- Local loopback HTTP/SSE adapter for AISH session/event APIs.
- Windows-aware paths and configuration.
- GigaChat through the existing local gpt2giga OpenAI-compatible endpoint.

## Explicitly out of scope

- WSL2, Ubuntu, Bash emulation.
- AISH Linux TUI and UOS Qt/QML UI.
- Reusing Mastra as the agent runtime.
- Silent bypass of AISH security policy or approvals.

No runtime executable is placed here yet. The AISH dependency graph currently contains Unix-only crates and must be ported and tested before a working Windows host can be claimed. See:

- [Compatibility audit](../docs/AISH_WINDOWS_COMPATIBILITY_AUDIT.md)
- [Port plan](../docs/AISH_WINDOWS_PORT_PLAN.md)
