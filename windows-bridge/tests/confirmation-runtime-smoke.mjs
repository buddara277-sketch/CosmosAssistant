import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
let child, temp;
try {
  temp = await mkdtemp(path.join(os.tmpdir(), "cosmos-bridge-confirmation-"));
  const port = await freePort();
  child = spawn(process.execPath, [fileURLToPath(new URL("../server.js", import.meta.url))], {
    cwd: temp,
    env: { ...process.env, HOME: temp, USERPROFILE: temp, LOCALAPPDATA: temp, COSMOS_BRIDGE_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(`Bridge exited early (${child.exitCode}).\n${stdout}\n${stderr}`);
    try { const r = await fetch(base + "/api/ping"); if (r.ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert.ok(ready, `Bridge did not become ready.\n${stdout}\n${stderr}`);
  const token = (await readFile(path.join(temp, ".cosmos-pc-bridge", "access-token"), "utf8")).trim();
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const catalogResponse = await fetch(base + "/api/agent/tools", { headers });
  assert.equal(catalogResponse.status, 200);
  const catalog = await catalogResponse.json();
  assert.ok(catalog.tools.length > 0);
  assert.ok(catalog.tools.every(tool => !tool.name.endsWith("_confirmed")));
  assert.ok(!catalog.tools.some(tool => tool.name === "open_website"), "Legacy CDP navigation must not be advertised");
  assert.ok(!catalog.tools.some(tool => tool.name === "open_browser_url"), "Legacy CDP navigation must not be advertised");
  assert.ok(!catalog.tools.some(tool => tool.name === "control_browser_media"), "Legacy CDP media control must not be advertised");
  assert.ok(!catalog.tools.some(tool => tool.name === "upload_browser_file"), "CDP file upload must not be advertised");
  assert.ok(!catalog.tools.some(tool => tool.name === "send_telegram_message"), "CDP Telegram automation must not be advertised");
  assert.ok(catalog.tools.some(tool => tool.name === "open_default_browser_url"), "Ordinary Edge navigation must remain available");
  assert.ok(catalog.tools.some(tool => tool.name === "desktop_action"), "Windows desktop input must remain available");

  const blockedLegacyCall = await fetch(base + "/api/agent/tools/execute", {
    method: "POST", headers,
    body: JSON.stringify({ name: "open_website", args: { url: "https://vk.com" } }),
  });
  assert.equal(blockedLegacyCall.status, 409);
  const blockedLegacyResult = await blockedLegacyCall.json();
  assert.equal(blockedLegacyResult.code, "CDP_DISABLED_LIVE_VISION");
  for (const name of ["send_telegram_message", "upload_browser_file"]) {
    const blocked = await fetch(base + "/api/agent/tools/execute", {
      method: "POST", headers, body: JSON.stringify({ name, args: {} }),
    });
    assert.equal(blocked.status, 409, name + " must be blocked at the Bridge boundary");
  }

  const execute = await fetch(base + "/api/agent/tools/execute", {
    method: "POST", headers,
    body: JSON.stringify({ name: "desktop_action", args: { action: "click", x: 320, y: 240 } }),
  });
  assert.equal(execute.status, 200);
  const pending = (await execute.json()).result;
  assert.equal(pending.confirmationRequired, true, "A desktop click must create a pending confirmation");
  assert.match(pending.confirmationId, /^[a-f0-9]{64}$/);

  const detailResponse = await fetch(base + "/api/agent/confirmations/" + pending.confirmationId, { headers });
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.toolName, "desktop_action");
  assert.equal(detail.args.x, 320);
  assert.equal(detail.args.y, 240);

  const cancel = await fetch(base + "/api/agent/confirmations/cancel", {
    method: "POST", headers, body: JSON.stringify({ confirmationId: pending.confirmationId }),
  });
  assert.equal(cancel.status, 200);
  assert.equal((await cancel.json()).cancelled, true);

  const replay = await fetch(base + "/api/agent/confirmations/execute", {
    method: "POST", headers, body: JSON.stringify({ confirmationId: pending.confirmationId }),
  });
  assert.equal(replay.status, 410, "Cancelled confirmation must never execute or be replayable");
  console.log("Bridge confirmation runtime smoke OK: legacy CDP tools are blocked, desktop clicks require approval, pending details are retrievable, and cancellation blocks execution.");
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), delay(3000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  if (temp) await rm(temp, { recursive: true, force: true });
}
