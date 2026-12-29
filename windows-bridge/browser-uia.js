"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function run(action, args = {}, context = {}) {
  if (process.platform !== "win32") throw new Error("Управление вкладками доступно только в Windows.");
  const scriptPath = path.join(__dirname, "browser-uia.ps1");
  if (!fs.existsSync(scriptPath)) throw new Error("Не найден browser-uia.ps1.");
  const payload = { action, args: args || {}, confirmed: context.confirmed === true };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-PayloadBase64", encoded], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => { if (settled) return; settled = true; child.kill(); reject(new Error("Windows UI Automation не ответил за 15 секунд.")); }, 15000);
    child.stdout.on("data", chunk => { stdout += chunk.toString("utf8"); if (stdout.length > 2 * 1024 * 1024) { child.kill(); } });
    child.stderr.on("data", chunk => { stderr += chunk.toString("utf8"); if (stderr.length > 12000) stderr = stderr.slice(-12000); });
    child.once("error", error => { if (settled) return; settled = true; clearTimeout(timer); reject(error); });
    child.once("close", code => {
      if (settled) return; settled = true; clearTimeout(timer);
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      let result;
      try { result = JSON.parse(line || "{}"); } catch { return reject(new Error((stderr || stdout || "Не удалось разобрать ответ UI Automation.").slice(-2000))); }
      if (code !== 0 || result.ok !== true) {
        const error = new Error(result.error || stderr.trim() || "Операция UI Automation не выполнена.");
        if (result.code) error.code = result.code;
        if (result.details) error.details = result.details;
        return reject(error);
      }
      resolve(result);
    });
  });
}
module.exports = { run };
