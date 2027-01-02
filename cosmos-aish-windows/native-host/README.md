# Cosmos AISH Windows Host primitives

This crate is the first native-Windows port layer. It is **not yet wired into AISH's aish-chat tool registry**, and it does not claim to be a complete agent runtime.

## Implemented

- Native Windows PowerShell process launch (Windows build only).
- No Bash emulation.
- Explicit allow-once approval value required by the execution API.
- Workspace-root canonicalization and working-directory boundary check.
- Bounded timeout (1–300 seconds) and output (up to 1 MiB).
- Child process is configured with kill_on_drop.
- PowerShell is resolved from %SystemRoot%\\System32, not from PATH.

## Not implemented yet

- AISH policy engine integration and UI approval event round-trip.
- Windows Job Object process-tree termination (kill_on_drop alone does not guarantee descendants are terminated).
- Constrained Language Mode / AppContainer / Windows Sandbox isolation.
- AISH file, grep/glob, Python, MCP stdio and persistent session adapters.
- Native HTTP/SSE adapter to the existing Cosmos web UI.

Until the AISH policy engine is connected, this crate must not be exposed as an unrestricted public HTTP endpoint or used as a standalone shell service.

## Build

On a Windows machine with Rust 1.89+:

```powershell
cargo test --manifest-path .\\cosmos-aish-windows\\native-host\\Cargo.toml
cargo check --manifest-path .\\cosmos-aish-windows\\native-host\\Cargo.toml --target x86_64-pc-windows-msvc
```

The host's PowerShell execution path is compiled only for Windows. Non-Windows builds return an explicit unsupported-platform error.
