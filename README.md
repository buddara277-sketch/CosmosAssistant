# CosmosAssistant — Windows AI assistant

CosmosAssistant is a desktop AI assistant for Windows. It connects a cloud GigaChat model to a local Windows Bridge, Edge browser automation, document tools and a Mastra orchestration API.

The Android assistant with on-device local models is a separate project and is not part of this repository.

## Components

- `windows-bridge/` — local HTTP API, web UI, Windows/Edge/Office tools (`127.0.0.1:47821`).
- `gpt2giga-proxy/` — GigaChat API adapter (`127.0.0.1:8090`).
- `cosmos-mastra-bridge-integration/` — Mastra HTTP API, planning and tool orchestration (`127.0.0.1:8091`).
- `cosmos-mastra-slice/` — environment and npm supply-chain preflight checks.
- `docs/` — architecture, acceptance criteria, UI roadmap and GigaChat capability notes.

## Architecture

1. The web UI sends a user turn to Mastra.
2. Mastra routes model requests through GigaChat Proxy.
3. Mastra invokes local capabilities through the authenticated Windows Bridge.
4. Bridge owns the authoritative confirmation boundary for consequential browser actions.

Some local document discovery/opening and GitHub Monitor operations still use direct Bridge routes; they have not all been migrated through Mastra. See `docs/COSMOS_FULL_STACK_ARCHITECTURE.md` for current boundaries.

## Requirements

- Windows 10/11 x64.
- Node.js 22.12+ (Node.js 24 recommended).
- Python 3 and Python Launcher for the GigaChat Proxy and Office dependencies.
- Microsoft Edge.
- Valid GigaChat credentials.
- Network access to npm/PyPI during dependency setup.

## Setup

1. Copy `gpt2giga-proxy/.env.example` to `gpt2giga-proxy/.env`.
2. Copy `cosmos-mastra-bridge-integration/.env.example` to `cosmos-mastra-bridge-integration/.env`.
3. Enter credentials locally. Never paste secrets into chat or commit them.
4. Run the supply-chain preflight and dependency setup below.

```powershell
Set-Location .\cosmos-mastra-slice
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-environment.ps1
npm run supply-chain:preflight
Set-Location ..\cosmos-mastra-bridge-integration
npm install --package-lock-only --ignore-scripts
Set-Location ..\cosmos-mastra-slice
npm run supply-chain:verify-lock
Set-Location ..\cosmos-mastra-bridge-integration
npm ci --ignore-scripts
npm audit signatures
npm audit
npm run check
```

Continue only if signature verification and `npm audit` succeed. Do not use `npm audit fix --force`; dependency updates must be reviewed and pinned deliberately.

## Start and stop

From the repository root, run `START-COSMOS.cmd` or:

```powershell
.\scripts\start-cosmos.ps1
```

The launcher prepares the pinned GigaChat Proxy virtual environment if needed, validates local configuration and shared API keys, starts only missing services, checks local endpoints and opens the UI at `http://127.0.0.1:47821`.

Stop only this stack with `STOP-COSMOS.cmd` or:

```powershell
.\scripts\stop-cosmos.ps1
```

The stop script is designed to stop only processes owned by this launcher. Existing unrelated processes are left alone.

## Diagnostics

Run the integrated Windows check after starting the stack:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-cosmos-stack.ps1
```

`-SkipEdge` is a partial check only; it must not be reported as a full pass. The diagnostic script does not perform real GigaChat file uploads.

## CI coverage and release status

GitHub Actions checks Bridge JavaScript, UI inline scripts, PowerShell syntax, regression contracts, the Bridge confirmation boundary, and Mastra runtime/attachment behavior against local test doubles.

These checks do not prove the real GigaChat account, Windows process lifecycle or real DOCX/XLSX operations on a user's machine. The Edge URL-launch check uses the ordinary Windows handoff to the existing Edge Default profile and does not require CDP or Remote Debugging. Interactive DOM automation remains optional and works only when a CDP endpoint is already available. Until that is completed, this is an integration candidate, not a production-ready release.

Current component versions: Windows Bridge `0.7.13`, Mastra HTTP API `0.1.5`, GigaChat Proxy `gpt2giga==0.3.3a1` (pre-release package).

## Security

- Bind local services to loopback only.
- Keep API keys, GigaChat credentials, Bridge bearer tokens, browser profiles, cookies, databases and backups out of Git.
- Consequential browser actions require explicit Bridge-owned confirmation.
- Do not automatically retry unknown write operations.
- Rotate any secrets that may have been exposed previously.

Russian documentation: [README_RU.md](README_RU.md).
