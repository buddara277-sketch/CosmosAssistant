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


## Windows process supervision status

The PowerShell executor now assigns the spawned process to a Windows Job Object
configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Closing the job handle
terminates processes that remain assigned to that job, including descendants.

Important limits:

- Job Objects supervise process lifetime; they are **not** a filesystem or
  network sandbox.
- Assignment occurs immediately after process creation, not before the child
  executes its first instruction. Do not treat this as a pre-execution security
  boundary.
- If Windows refuses Job Object assignment, execution fails closed.
- The current approval token is an in-process capability placeholder. It is
  not yet cryptographically or IPC-bound to a confirmed UI event. Do not expose
  this crate as a standalone privileged execution service until that boundary
  is implemented.
- Windows CI must pass before this host is considered build-verified.
