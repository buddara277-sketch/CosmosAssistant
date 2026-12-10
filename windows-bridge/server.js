"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const HOST = "127.0.0.1";
const PORT = Number(process.env.COSMOS_BRIDGE_PORT || 47821);
const DATA_DIR = path.join(os.homedir(), ".cosmos-pc-bridge");
const TOKEN_FILE = path.join(DATA_DIR, "access-token");
const MAX_READ_BYTES = 1024 * 1024;
const MAX_RESULTS = 200;
const MODEL_PROVIDERS = {
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", label: "OpenRouter" },
  siliconflow: { baseUrl: "https://api.siliconflow.cn/v1", label: "SiliconFlow" },
  gigachat: { baseUrl: "https://api.giga.chat/v1", label: "GigaChat" }
};
let modelConfig = { provider: "openrouter", model: "openrouter/free", apiKey: "" };
let gigaAccessToken = "";
let gigaAccessTokenExpiresAt = 0;

fs.mkdirSync(DATA_DIR, { recursive: true });
let token;
try {
  token = fs.readFileSync(TOKEN_FILE, "utf8").trim();
} catch {
  token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600, flag: "wx" });
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(body);
}

function authorized(req) {
  const supplied = req.headers.authorization || "";
  const candidate = supplied.startsWith("Bearer ") ? supplied.slice(7) : "";
  return candidate.length === token.length &&
    crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(token));
}

async function readJson(req, maxBytes = 1024 * 1024) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > maxBytes) throw new Error("Слишком большой запрос.");
  }
  return raw ? JSON.parse(raw) : {};
}

function localRoots() {
  if (process.platform !== "win32") return [path.parse(os.homedir()).root];
  const roots = [];
  for (let code = 65; code <= 90; code++) {
    const root = String.fromCharCode(code) + ":\\";
    try { if (fs.statSync(root).isDirectory()) roots.push(root); } catch {}
  }
  return roots;
}

function safePath(input) {
  if (typeof input !== "string" || !path.isAbsolute(input)) throw new Error("Укажите абсолютный путь.");
  return path.resolve(input);
}

function ignoredDirectory(fullPath) {
  const name = path.basename(fullPath).toLowerCase();
  return new Set(["$recycle.bin", "system volume information", "windows", "program files",
    "program files (x86)", "programdata", "node_modules", ".git"]).has(name);
}

async function searchFolders(query, folderNameOnly) {
  const needle = query.toLocaleLowerCase();
  const queue = localRoots();
  const found = [];
  let visited = 0;
  const maxVisited = 150000;
  while (queue.length && found.length < MAX_RESULTS && visited < maxVisited) {
    const current = queue.shift();
    let entries;
    try { entries = await fs.promises.readdir(current, { withFileTypes: true }); } catch { continue; }
    visited++;
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredDirectory(full)) {
          if (folderNameOnly && entry.name.toLocaleLowerCase() === needle) {
            found.push({ path: full, type: "directory" });
            if (found.length >= MAX_RESULTS) break;
          }
          queue.push(full);
        }
      } else if (!folderNameOnly && entry.name.toLocaleLowerCase().includes(needle)) {
        found.push({ path: full, type: "file", bytes: safeSize(full) });
        if (found.length >= MAX_RESULTS) break;
      }
    }
  }
  return { results: found, foldersVisited: visited, truncated: queue.length > 0 };
}

function safeSize(file) {
  try { return fs.statSync(file).size; } catch { return null; }
}

function providerUrl(provider, suffix) {
  const item = MODEL_PROVIDERS[provider];
  if (!item) throw new Error("Неизвестный провайдер.");
  return item.baseUrl + suffix;
}

async function gigaChatAccessToken() {
  if (gigaAccessToken && gigaAccessTokenExpiresAt > Date.now() + 60000) return gigaAccessToken;
  if (!modelConfig.apiKey) throw new Error("Добавьте ключ авторизации GigaChat.");
  const response = await fetch("https://ngw.devices.sberbank.ru:9443/api/v2/oauth", {
    method: "POST",
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "RqUID": crypto.randomUUID(),
      "Authorization": "Basic " + modelConfig.apiKey
    },
    body: new URLSearchParams({ scope: "GIGACHAT_API_PERS" }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(data.message || data.error || ("GigaChat: ошибка получения токена HTTP " + response.status));
  }
  const rawExpiry = Number(data.expires_at || 0);
  gigaAccessTokenExpiresAt = rawExpiry ? (rawExpiry < 1000000000000 ? rawExpiry * 1000 : rawExpiry) : Date.now() + 25 * 60 * 1000;
  gigaAccessToken = data.access_token;
  return gigaAccessToken;
}

async function providerAuthorization(provider) {
  if (provider === "gigachat") return "Bearer " + await gigaChatAccessToken();
  return modelConfig.apiKey ? "Bearer " + modelConfig.apiKey : "";
}

async function fetchModelList(provider) {
  const url = providerUrl(provider, "/models");
  const headers = {};
  const authorization = await providerAuthorization(provider);
  if (authorization) headers.Authorization = authorization;
  if (provider === "gigachat") headers["User-Agent"] = "CosmosAssistant/0.3";
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || data.message || ("HTTP " + response.status));
  const models = Array.isArray(data.data) ? data.data : [];
  return models.map(m => ({
    id: m.id,
    name: m.name || m.id,
    free: Number(m.pricing?.prompt || 0) === 0 && Number(m.pricing?.completion || 0) === 0,
    contextLength: m.context_length || null
  })).sort((a, b) => a.id.localeCompare(b.id));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://" + HOST + ":" + PORT);
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    try {
      const page = await fs.promises.readFile(path.join(__dirname, "index.html"));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      return res.end(page);
    } catch { return send(res, 500, { error: "Не удалось открыть локальную панель." }); }
  }
  if (req.method === "GET" && url.pathname === "/api/ping") return send(res, 200, { ok: true, name: "Cosmos PC Bridge" });
  if (req.method === "GET" && url.pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
  if (!authorized(req)) return send(res, 401, { error: "Требуется локальный токен доступа." });

  try {
    if (req.method === "GET" && url.pathname === "/api/status") {
      return send(res, 200, { ok: true, name: "Cosmos PC Bridge", version: "0.2.0",
        platform: process.platform, node: process.version, access: "read-only", roots: localRoots(),
        model: { provider: modelConfig.provider, configured: Boolean(modelConfig.apiKey), model: modelConfig.model } });
    }
    if (req.method === "GET" && url.pathname === "/api/drives") return send(res, 200, { drives: localRoots() });
    if (req.method === "GET" && url.pathname === "/api/list") {
      const target = safePath(url.searchParams.get("path") || "");
      const stat = await fs.promises.stat(target);
      if (!stat.isDirectory()) return send(res, 400, { error: "Путь не является папкой." });
      const entries = await fs.promises.readdir(target, { withFileTypes: true });
      const items = entries.slice(0, MAX_RESULTS).map(entry => {
        const full = path.join(target, entry.name);
        return { name: entry.name, path: full, type: entry.isDirectory() ? "directory" : "file",
          bytes: entry.isFile() ? safeSize(full) : null };
      });
      return send(res, 200, { path: target, items, truncated: entries.length > MAX_RESULTS });
    }
    if (req.method === "GET" && url.pathname === "/api/search-folders") {
      const name = (url.searchParams.get("name") || "").trim();
      if (!name || name.length > 100) return send(res, 400, { error: "Укажите имя папки (до 100 символов)." });
      return send(res, 200, await searchFolders(name, true));
    }
    if (req.method === "GET" && url.pathname === "/api/search-files") {
      const query = (url.searchParams.get("q") || "").trim();
      if (!query || query.length > 100) return send(res, 400, { error: "Укажите поисковый запрос (до 100 символов)." });
      return send(res, 200, await searchFolders(query, false));
    }
    if (req.method === "GET" && url.pathname === "/api/read") {
      const target = safePath(url.searchParams.get("path") || "");
      const stat = await fs.promises.stat(target);
      if (!stat.isFile()) return send(res, 400, { error: "Путь не является файлом." });
      if (stat.size > MAX_READ_BYTES) return send(res, 413, { error: "Файл больше 1 МБ." });
      const content = await fs.promises.readFile(target, "utf8");
      return send(res, 200, { path: target, bytes: stat.size, content });
    }
    if (req.method === "GET" && url.pathname === "/api/assistant/config") {
      return send(res, 200, { provider: modelConfig.provider, model: modelConfig.model,
        configured: Boolean(modelConfig.apiKey), keyHint: modelConfig.apiKey ? "Ключ сохранён в памяти процесса" : "Ключ не задан" });
    }
    if (req.method === "POST" && url.pathname === "/api/assistant/config") {
      const body = await readJson(req, 12000);
      const provider = String(body.provider || "");
      const model = String(body.model || "").trim();
      const apiKey = String(body.apiKey || "").trim();
      if (!MODEL_PROVIDERS[provider]) return send(res, 400, { error: "Выберите поддерживаемого провайдера." });
      if (!model || model.length > 180) return send(res, 400, { error: "Укажите идентификатор модели." });
      if (apiKey) { modelConfig.apiKey = apiKey; gigaAccessToken = ""; gigaAccessTokenExpiresAt = 0; }
      modelConfig.provider = provider;
      modelConfig.model = model;
      return send(res, 200, { ok: true, provider, model, configured: Boolean(modelConfig.apiKey),
        note: "Ключ хранится только в оперативной памяти и исчезнет после остановки Bridge." });
    }
    if (req.method === "GET" && url.pathname === "/api/assistant/models") {
      if (!modelConfig.apiKey && modelConfig.provider !== "openrouter") {
        return send(res, 400, { error: "Сначала укажите API-ключ провайдера." });
      }
      return send(res, 200, { models: await fetchModelList(modelConfig.provider) });
    }
    if (req.method === "POST" && url.pathname === "/api/assistant/chat") {
      if (!modelConfig.apiKey) return send(res, 400, { error: "Сначала добавьте API-ключ." });
      const body = await readJson(req, 200000);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      if (!messages.length || messages.length > 30) return send(res, 400, { error: "Передайте от 1 до 30 сообщений." });
      const safeMessages = messages.map(m => ({
        role: ["system", "user", "assistant"].includes(m.role) ? m.role : "user",
        content: String(m.content || "").slice(0, 30000)
      }));
      const authorization = await providerAuthorization(modelConfig.provider);
      const chatHeaders = { "Authorization": authorization, "Content-Type": "application/json" };
      if (modelConfig.provider === "gigachat") chatHeaders["User-Agent"] = "CosmosAssistant/0.3";
      const response = await fetch(providerUrl(modelConfig.provider, "/chat/completions"), {
        method: "POST",
        headers: chatHeaders,
        body: JSON.stringify({ model: modelConfig.model, messages: safeMessages, temperature: 0.3, stream: false }),
        signal: AbortSignal.timeout(90000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return send(res, response.status, { error: data.error?.message || data.message || ("Провайдер вернул HTTP " + response.status) });
      return send(res, 200, { text: data.choices?.[0]?.message?.content || "", model: data.model || modelConfig.model,
        usage: data.usage || null, provider: modelConfig.provider });
    }
    return send(res, 404, { error: "Маршрут не найден." });
  } catch (error) {
    return send(res, 400, { error: error.message || "Ошибка операции." });
  }
});

server.listen(PORT, HOST, () => {
  console.log("");
  console.log("Cosmos PC Bridge запущен: http://" + HOST + ":" + PORT);
  console.log("Токен доступа (не публикуйте и не отправляйте его): " + token);
  console.log("Доступ к локальным дискам: чтение и поиск.");
  console.log("Остановка: Ctrl+C.");
  console.log("");
});
