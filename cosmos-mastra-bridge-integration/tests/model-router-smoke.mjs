import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}
async function json(req, res, body, status = 200) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data) });
  res.end(data);
}
const proxyRequests = [];
const proxy = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.url === "/v1/models" && req.method === "GET") return json(req, res, { data: [{ id: "GigaChat-3-Ultra" }] });
  if (req.url === "/v1/files" && req.method === "POST") return json(req, res, { id: "smoke-resume-file" });
  if (req.url === "/v1/files/smoke-resume-file/delete" && req.method === "POST") return json(req, res, { deleted: true });
  if (req.url === "/v1/chat/completions" && req.method === "POST") {
    const body = JSON.parse(raw);
    proxyRequests.push(body);
    return json(req, res, {
      id: "chatcmpl-cosmos-smoke",
      object: "chat.completion",
      created: 1,
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: body.messages.some(message => Array.isArray(message.attachments)) ? "resume-extracted-context" : body.messages.some(message => typeof message.content === "string" && message.content.includes("resume-extracted-context")) ? "attachment-agent-smoke-ok" : "runtime-smoke-ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  }
  return json(req, res, { error: "Unexpected proxy route: " + req.method + " " + req.url }, 404);
});
const bridge = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/api/agent/tools") {
    return json(req, res, { tools: [
      { name: "smoke_noop", description: "Smoke-test tool", parameters: { type: "object", properties: {}, required: [] } },
      { name: "open_website", description: "Legacy CDP tool must be filtered", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
      { name: "open_browser_url", description: "Legacy CDP tool must be filtered", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
      { name: "control_browser_media", description: "Legacy CDP tool must be filtered", parameters: { type: "object", properties: {}, required: [] } },
      { name: "open_default_browser_url", description: "Open ordinary Edge without CDP", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
      { name: "desktop_action", description: "Windows desktop input", parameters: { type: "object", properties: { action: { type: "string" } }, required: ["action"] } }
    ] });
  }
  if (req.method === "GET" && req.url === "/api/status") return json(req, res, { version: "0.7.14" });
  return json(req, res, { error: "Unexpected Bridge route: " + req.method + " " + req.url }, 404);
});
let child;
let temp;
try {
  const proxyPort = await listen(proxy);
  const bridgePort = await listen(bridge);
  const apiProbe = createServer();
  const apiPort = await listen(apiProbe);
  await new Promise(resolve => apiProbe.close(resolve));
  temp = await mkdtemp(path.join(os.tmpdir(), "cosmos-mastra-smoke-"));
  child = spawn(process.execPath, [fileURLToPath(new URL("../scripts/mastra-http.mjs", import.meta.url))], {
    cwd: temp,
    env: {
      ...process.env,
      COSMOS_MASTRA_HOST: "127.0.0.1",
      COSMOS_MASTRA_PORT: String(apiPort),
      COSMOS_BRIDGE_URL: `http://127.0.0.1:${bridgePort}`,
      COSMOS_BRIDGE_TOKEN: "smoke-bridge-token",
      GPT2GIGA_BASE_URL: `http://127.0.0.1:${proxyPort}/v1`,
      GPT2GIGA_API_KEY: "smoke-model-key",
      COSMOS_AGENT_MAX_STEPS: "2",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const api = `http://127.0.0.1:${apiPort}`;
  let health;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`Mastra process exited early (${child.exitCode}).\n${stdout}\n${stderr}`);
    try {
      const response = await fetch(api + "/health", { headers: { authorization: "Bearer smoke-bridge-token" } });
      if (response.ok) { health = await response.json(); break; }
    } catch {}
    await delay(250);
  }
  assert.ok(health, `Mastra HTTP API did not become ready.\n${stdout}\n${stderr}`);
  assert.equal(health.mastra?.version, "0.1.4");
  assert.equal(health.mastra?.build, "livevision-install-2026-12-28.1");
  const response = await fetch(api + "/api/chat", {
    method: "POST",
    headers: { authorization: "Bearer smoke-bridge-token", "content-type": "application/json" },
    body: JSON.stringify({ conversationId: "smoke-test", message: "Reply with the smoke-test token." }),
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.status, "complete", JSON.stringify(result));
  assert.match(result.text, /runtime-smoke-ok/);
  assert.equal(proxyRequests.length, 1, "Expected exactly one Chat Completions request");
  assert.equal(proxyRequests[0].model, "GigaChat-3-Ultra", "Mastra must strip the custom/ router prefix before proxying");
  const firstTools = (proxyRequests[0].tools || []).map(tool => tool.function?.name || tool.name).filter(Boolean);
  assert.ok(firstTools.includes("open_default_browser_url"), "The ordinary Edge URL tool must be exposed to the model");
  assert.ok(firstTools.includes("desktop_action"), "Windows desktop input must be exposed to the model");
  assert.ok(firstTools.includes("gigachat_analyze_screen"), "Live Vision analysis must be exposed to the model");
  assert.ok(firstTools.includes("gigachat_find_music"), "Deterministic VK music search must be exposed to the model");
  for (const legacyName of ["open_website", "open_browser_url", "control_browser_media", "upload_browser_file", "send_telegram_message", "click_browser_ref", "read_browser_page"]) {
    assert.ok(!firstTools.includes(legacyName), "Legacy CDP tool must not be exposed: " + legacyName);
  }
  const pdfData = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF").toString("base64");
  const attachmentResponse = await fetch(api + "/api/chat", {
    method: "POST",
    headers: { authorization: "Bearer smoke-bridge-token", "content-type": "application/json" },
    body: JSON.stringify({
      conversationId: "attachment-smoke-test",
      message: "Используй приложенное резюме и найди подходящие вакансии.",
      attachments: [{ kind: "document", name: "resume.pdf", dataUrl: "data:application/pdf;base64," + pdfData }],
    }),
  });
  const attachmentResult = await attachmentResponse.json();
  const journalResponse = await fetch(api + "/api/journal?limit=60", { headers: { authorization: "Bearer smoke-bridge-token" } });
  const journal = journalResponse.ok ? await journalResponse.json() : null;
  assert.equal(attachmentResponse.status, 200, JSON.stringify({ attachmentResult, journal: journal?.events, stdout, stderr }));
  assert.equal(attachmentResult.status, "complete", JSON.stringify(attachmentResult));
  assert.match(attachmentResult.text, /attachment-agent-smoke-ok/);
  assert.equal(proxyRequests.length, 3, "PDF processing must call GigaChat once for extraction and Mastra once for the actual task");
  assert.ok(proxyRequests[1].messages.some(message => Array.isArray(message.attachments) && message.attachments.includes("smoke-resume-file")), "PDF must be attached to the extraction request");
  assert.ok(proxyRequests[2].messages.some(message => typeof message.content === "string" && message.content.includes("resume-extracted-context")), "Extracted PDF context must be forwarded into the Mastra agent request");
  const agentRequestText = JSON.stringify(proxyRequests[2]);
  assert.match(agentRequestText, /СЦЕНАРИЙ: ПОИСК И ОТБОР ВАКАНСИЙ ПО РЕЗЮМЕ/, "Resume attachment task must receive the dedicated vacancy workflow instructions");
  assert.match(agentRequestText, /search_pc_files/, "Agent request must expose local resume discovery");
  assert.match(agentRequestText, /read_pc_document/, "Agent request must expose PDF/DOCX reading");
  assert.match(agentRequestText, /gigachat_web_search/, "Agent request must expose live web search");
  assert.match(agentRequestText, /gigachat_extract_url/, "Agent request must expose page-level vacancy verification");
  assert.match(agentRequestText, /create_spreadsheet/, "Agent request must expose XLSX output");
  console.log("Mastra runtime + PDF attachment smoke OK: startup, LibSQL storage, custom model resolver, Chat Completions request, and /api/chat response.");
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), delay(3000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  await new Promise(resolve => proxy.close(resolve));
  await new Promise(resolve => bridge.close(resolve));
  if (temp) await rm(temp, { recursive: true, force: true });
}
