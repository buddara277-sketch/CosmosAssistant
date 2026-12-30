import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = relative => readFile(path.join(root, relative), "utf8");
const readMastra = () => readFile(path.join(root, "..", "cosmos-mastra-bridge-integration", "scripts", "mastra-http.mjs"), "utf8");
const readExecutionAudit = () => readFile(path.join(root, "..", "cosmos-mastra-bridge-integration", "scripts", "mastra-execution-audit.mjs"), "utf8");

test("browser UI mutations require the target Edge window to remain foreground", async () => {
  const script = await read("browser-uia.ps1");
  assert.match(script, /function Assert-TargetWindowForeground/);
  for (const action of ["click", "type", "press_key", "scroll", "switch_tab"]) {
    const start = script.indexOf("'"+action+"' {");
    assert.notEqual(start, -1, "missing action "+action);
    const end = script.indexOf("\n    '", start + 1);
    const block = script.slice(start, end < 0 ? undefined : end);
    assert.match(block, /Assert-TargetWindowForeground/, action+" must recheck foreground");
  }
  assert.match(script, /TARGET_WINDOW_NOT_FOREGROUND/);
  assert.match(script, /windowHwnd=\[string\]\$window\.Hwnd/);
  assert.match(script, /foregroundHwnd=\[string\]\$currentForeground\.Hwnd/);
  assert.match(script, /foregroundPid=\$currentForeground\.Pid/);
  assert.match(script, /\$processId/);
  assert.doesNotMatch(script, /\$pid\s*=/i, "must not overwrite PowerShell automatic $PID");
  assert.doesNotMatch(script, /AppActivate/);
});

test("browser text entry uses physical Unicode input, not ValuePattern.SetValue", async () => {
  const script = await read("browser-uia.ps1");
  assert.match(script, /SendUnicodeText\(\$value\)/);
  assert.match(script, /SendInput\(/);
  assert.match(script, /Current\.HasKeyboardFocus/);
  assert.match(script, /Find-CurrentElementByRuntimeId/);
  assert.match(script, /INPUT_READBACK_MISMATCH/);
  assert.doesNotMatch(script, /\.SetValue\(/);
});

test("unverified browser actions cannot return an OK tool result", async () => {
  const script = await read("browser-uia.ps1");
  for (const code of ["ACTION_SENT_UNVERIFIED", "KEY_DISPATCH_UNVERIFIED", "SCROLL_DISPATCH_UNVERIFIED"]) {
    assert.match(script, new RegExp("code='"+code+"'"));
  }
  assert.match(script, /verified=\$false/);
  const wrapper = await read("browser-uia.js");
  assert.match(wrapper, /result\.ok !== true/);
});

test("Mastra verifies Enter search with fresh before and after result-container snapshots", async () => {
  const mastra = await readMastra();
  assert.match(mastra, /compareBrowserSearchSnapshots/);
  assert.match(mastra, /resultContainerRuntimeId/);
  assert.match(mastra, /activeTask\.pendingSearchVerification/);
  assert.match(mastra, /browser_search_verified/);
  assert.match(mastra, /SEARCH_VERIFICATION_SEQUENCE_BROKEN/);
  assert.match(mastra, /result\.dispatchAttempted===true\|\|result\.actionSent===true/);
});

test("browser tool descriptions distinguish input verification from page-state verification", async () => {
  const server = await read("server.js");
  assert.match(server, /реальными Unicode SendInput событиями/);
  assert.match(server, /Сам факт Invoke не считается подтверждением изменения страницы/);
  assert.match(server, /не подтверждает изменение страницы/);
});

test("desktop input dispatch is never reported as a verified UI result", async () => {
  const input = await read("desktop-input.ps1");
  const vision = await read("vision-runtime.js");
  const mastra = await readMastra();
  const server = await read("server.js");
  const audit = await readExecutionAudit();
  assert.match(input, /code='DESKTOP_ACTION_UNVERIFIED'/);
  assert.match(input, /verified=\$false/);
  assert.match(input, /dispatchComplete=/);
  assert.match(vision, /parsed\.code\|\|"DESKTOP_ACTION_UNVERIFIED"/);
  assert.match(vision, /parsed\.error\|\|/);
  assert.match(mastra, /failed=isToolFailure\(result\)/);
  assert.doesNotMatch(audit, /result\.verified === false/);
  assert.match(audit, /result\.dispatchAttempted === true && result\.verified !== true/);
  assert.match(mastra, /КРИТИЧЕСКИ ВАЖНО О ДОСТОВЕРНОСТИ/);
  assert.match(mastra, /результат не подтверждён/);
  assert.match(server, /не подтверждает изменение интерфейса/);
});

test("Bridge status exposes the exact running entrypoint and source fingerprints", async () => {
  const server = await read("server.js");
  assert.match(server, /const BRIDGE_RUNTIME_INFO = Object\.freeze\(/);
  assert.match(server, /entrypoint: __filename/);
  assert.match(server, /workingDirectory: process\.cwd\(\)/);
  assert.match(server, /sourceFingerprint\(path\.join\(__dirname, "browser-uia\.ps1"\)\)/);
  assert.match(server, /runtime: BRIDGE_RUNTIME_INFO/);
});
