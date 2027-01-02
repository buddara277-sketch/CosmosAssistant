# GigaChat protocol tests

Run from the CosmosAssistant repository root after the existing proxy is running:

```powershell
$env:GPT2GIGA_API_KEY = "your-local-proxy-key"
$env:COSMOS_GIGACHAT_MODEL = "GigaChat-3-Ultra"
node .\cosmos-aish-windows\tests\gigachat-toolcall-roundtrip.mjs
```

The script sends a single test function call to the local gpt2giga proxy, returns a fixed local result, and asks the model for the continuation. It does not execute a shell command or access user files. It never prints the API key.

Default endpoint: `http://127.0.0.1:8090/v2`. Override it with `COSMOS_GIGACHAT_BASE_URL`.

This verifies the proxy/model tool-call round-trip only. It does **not** prove AISH compatibility: the AISH port must also preserve the opaque `tools_state_id` field in streaming, in-memory messages and persisted session history.
