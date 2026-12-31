import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isPendingDispatchResult } = require("../browser-uia.js");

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

test("unverified browser dispatch is preserved for Mastra without becoming success", async () => {
  const script = await read("browser-uia.ps1");
  for (const code of ["ACTION_SENT_UNVERIFIED", "KEY_DISPATCH_UNVERIFIED", "SCROLL_DISPATCH_UNVERIFIED", "TAB_SWITCH_UNVERIFIED"]) {
    assert.match(script, new RegExp("code='"+code+"'"));
  }
  assert.match(script, /verified=\$false/);
  const wrapper = await read("browser-uia.js");
  assert.match(wrapper, /PENDING_DISPATCH_CODES/);
  assert.match(wrapper, /code !== 0/);
  assert.doesNotMatch(wrapper, /code !== 0 \|\| result\.ok !== true/);

  for (const [code, dispatchField] of [
    ["ACTION_SENT_UNVERIFIED", "actionSent"],
    ["KEY_DISPATCH_UNVERIFIED", "dispatchAttempted"],
    ["SCROLL_DISPATCH_UNVERIFIED", "dispatchAttempted"],
    ["TAB_SWITCH_UNVERIFIED", "dispatchAttempted"]
  ]) {
    const pending = { ok: false, code, verified: false, [dispatchField]: true };
    assert.equal(isPendingDispatchResult(pending), true, code);
    assert.equal(pending.ok, false, "pending dispatch must never be promoted to success");
  }
  assert.equal(isPendingDispatchResult({ ok: false, code: "ACTION_SENT_UNVERIFIED", verified: false }), false,
    "a status code without dispatch evidence must remain an error");
  assert.equal(isPendingDispatchResult({ ok: true, code: "ACTION_SENT_UNVERIFIED", verified: true, actionSent: true }), false,
    "verified results are not pending");
  assert.equal(isPendingDispatchResult({ ok: false, code: "ACCESS_DENIED", verified: false, dispatchAttempted: true }), false,
    "genuine failures must not pass through");
});


test("Edge window targeting uses stable HWND/PID and normalizes invisible title characters", async () => {
  const server = await read("server.js");
  const script = await read("browser-uia.ps1");
  assert.match(server, /processId: \{ type: "integer" \}, windowHwnd: \{ type: "string" \}/);
  assert.match(server, /get_browser_controls[\s\S]*?windowHwnd: \{ type: "string" \}/);
  assert.match(script, /UIA_WINDOW_IDENTITY_NOT_FOUND/);
  assert.match(script, /Normalize-WindowText/);
  assert.match(script, /\\u200B/);
  assert.match(script, /windowHwnd=\[string\]\$w\.Hwnd/);
  assert.match(script, /processId=\$w\.Pid;windowHwnd=\[string\]\$w\.Hwnd/);
});

test("UIA timeout and action failures retain typed diagnostics", async () => {
  const wrapper = await read("browser-uia.js");
  const script = await read("browser-uia.ps1");
  assert.match(wrapper, /UIA_TIMEOUT/);
  assert.match(wrapper, /Math\.min\(30000/);
  assert.match(wrapper, /timeoutMs/);
  assert.match(script, /code=\$code;error=\$message;details=/);
  assert.match(script, /UIA_WINDOW_NOT_FOUND/);
  assert.match(script, /UIA_WINDOW_AMBIGUOUS/);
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
