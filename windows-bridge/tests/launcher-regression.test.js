import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = relative => readFile(path.join(root, relative), "utf8");

test("STOP-COSMOS preserves PID records unless a process is confirmed absent or stopped", async () => {
  const script = await read("scripts/stop-cosmos.ps1");
  assert.match(script, /Get-CimInstance -Query "SELECT ProcessId, Name, CommandLine FROM Win32_Process/);
  assert.match(script, /ownership not confirmed; untouched and retained/);
  assert.match(script, /could not verify or stop PID .*record retained/);
  assert.match(script, /if \(\$remaining\.Count -gt 0\)[\s\S]*?Move-Item[\s\S]*?else \{ Remove-Item/);
  assert.doesNotMatch(script, /foreach[\s\S]{0,500}Remove-Item -LiteralPath \$File -Force\s*\nWrite-Host/);
});

test("launcher requires the pinned Bridge and Mastra runtime versions", async () => {
  const script = await read("scripts/start-cosmos.ps1");
  assert.match(script, /health\.bridge\.version -ne '0\.7\.16'/);
  assert.match(script, /health\.mastra\.version -ne '0\.1\.6'/);
  assert.match(script, /\$commandMatches -or \$knownHealth/);
  assert.match(script, /Stop-TrackedStaleBridge \$token \$ProcessFile/);
  assert.match(script, /http:\/\/127\.0\.0\.1:47821\/api\/status/);
  assert.match(script, /\$health\.version -eq '0\.7\.15'/);
  assert.match(script, /\$health\.version -eq '0\.7\.16'/);
  assert.match(script, /устаревший Cosmos Bridge 0\.7\.15/);
  assert.match(script, /\$health\.mastra\.version -in @\('0\.1\.4','0\.1\.5','0\.1\.6'\)/);
  assert.match(script, /\$health\.mastra\.version -in @\('0\.1\.4','0\.1\.5'\)/);
  assert.match(script, /authenticated[\s\S]*?private Bridge token/);
  assert.match(script, /Stop-Process -Id \$pidOnPort -Force -ErrorAction Stop/);
  assert.match(script, /Start-Process -FilePath \$hostExe -Verb RunAs/);
  assert.match(script, /access is denied/i);
  assert.match(script, /Процесс не изменён/);
  assert.match(script, /GPT2GIGA_API_KEY в двух \.env-файлах не совпадают/);
});

test("CI runs Bridge, confirmation, Mastra, and attachment-chain regression gates", async () => {
  const workflow = await read(".github/workflows/bridge-check.yml");
  assert.match(workflow, /npm test --prefix windows-bridge/);
  assert.match(workflow, /confirmation-runtime-smoke\.mjs/);
  assert.match(workflow, /npm run check/);
  assert.match(workflow, /npm run smoke-test/);
});
