"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const PENDING_DISPATCH_CODES = new Set([
  "ACTION_SENT_UNVERIFIED",
  "KEY_DISPATCH_UNVERIFIED",
  "SCROLL_DISPATCH_UNVERIFIED",
  "TAB_SWITCH_UNVERIFIED"
]);

function isPendingDispatchResult(result) {
  return Boolean(
    result &&
    typeof result === "object" &&
    result.ok === false &&
    result.verified === false &&
    PENDING_DISPATCH_CODES.has(String(result.code || "")) &&
    (result.dispatchAttempted === true || result.actionSent === true)
  );
}

function run(action, args = {}, context = {}) {
  if (process.platform !== "win32") throw new Error("Управление вкладками доступно только в Windows.");
  const scriptPath = path.join(__dirname, "browser-uia.ps1");
  if (!fs.existsSync(scriptPath)) throw new Error("Не найден browser-uia.ps1.");
  const timeoutMs = Math.max(5000, Math.min(30000, Number(context.timeoutMs || args.timeoutMs || (action === "snapshot" || action === "list_tabs" ? 30000 : 15000)) || 15000));
  const payload = { action, args: args || {}, confirmed: context.confirmed === true };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-PayloadBase64", encoded], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      const error = new Error("Windows UI Automation action '" + action + "' не ответил за " + timeoutMs + " мс.");
      error.code = "UIA_TIMEOUT";
      error.details = { action, timeoutMs, processId: args.processId ?? null, windowHwnd: args.windowHwnd ?? null };
      reject(error);
    }, timeoutMs);
    child.stdout.on("data", chunk => { stdout += chunk.toString("utf8"); if (stdout.length > 2 * 1024 * 1024) { child.kill(); } });
    child.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); if (stderr.length > 12000) stderr = stderr.slice(-12000); });
    child.once("error", error => { if (settled) return; settled = true; clearTimeout(timer); reject(error); });
    child.once("close", code => {
      if (settled) return; settled = true; clearTimeout(timer);
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      let result;
      try { result = JSON.parse(line || "{}"); } catch { return reject(new Error((stderr || stdout || "Не удалось разобрать ответ UI Automation.").slice(-2000))); }
      if (code !== 0) {
        const error = new Error(result.error || stderr.trim() || "Операция UI Automation не выполнена.");
        error.code = result.code || "UIA_ACTION_FAILED";
        if (result.details) error.details = result.details;
        return reject(error);
      }
      if (result.ok !== true && !isPendingDispatchResult(result)) {
        const error = new Error(result.error || stderr.trim() || "Операция UI Automation не выполнена.");
        if (result.code) error.code = result.code;
        if (result.details) error.details = result.details;
        return reject(error);
      }
      // A dispatch-pending result is deliberately returned as ok:false. Mastra
      // must inspect a fresh UIA snapshot before deciding whether the action worked.
      resolve(result);
    });
  });
}
module.exports = { run, isPendingDispatchResult };
