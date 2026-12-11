"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const githubMonitor = require("./github-monitor");

const HOST = "127.0.0.1";
const PORT = Number(process.env.COSMOS_BRIDGE_PORT || 47821);
const DATA_DIR = path.join(os.homedir(), ".cosmos-pc-bridge");
const BROWSER_PROFILE_DIR = path.join(process.env.LOCALAPPDATA || DATA_DIR, "CosmosAssistant", "EdgeProfile");
const ALLOWED_BROWSER_HOSTS = new Set(["hh.ru", "avito.ru", "telegram.org", "t.me", "web.telegram.org", "vk.com", "github.com"]);
const BROWSER_SITES = {
  hh: "https://hh.ru/",
  avito: "https://www.avito.ru/",
  telegram: "https://web.telegram.org/",
  vk: "https://vk.com/",
  github: "https://github.com/"
};
const TOKEN_FILE = path.join(DATA_DIR, "access-token");
const MAX_READ_BYTES = 1024 * 1024;
const MAX_RESULTS = 200;
const MAX_TOOL_ROUNDS = 5;
const MAX_TOOL_TEXT = 12000;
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

function searchRoots() {
  if (process.platform !== "win32") return [os.homedir()];
  const desktop = path.join(os.homedir(), "Desktop");
  const candidates = [
    path.join(desktop, "Ai"),
    path.join(desktop, "проекты"),
    path.join(desktop, "ЛИЗА"),
    "D:\\Ai проекты"
  ];
  return candidates.filter(root => {
    try { return fs.statSync(root).isDirectory(); } catch { return false; }
  });
}

function isInsideSearchRoots(target) {
  const resolved = path.resolve(target);
  return searchRoots().some(root => {
    const relative = path.relative(path.resolve(root), resolved);
    return relative === "" || (!relative.startsWith(".."+path.sep) && relative !== ".." && !path.isAbsolute(relative));
  });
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
  const queue = searchRoots();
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



const LOCAL_FUNCTIONS = [
  { name: "search_pc_files", description: "Найти файлы на локальных дисках Windows по части имени. Только поиск, без изменения файлов.", parameters: { type: "object", properties: { query: { type: "string", description: "Часть имени файла, например резюме или договор" } }, required: ["query"] } },
  { name: "search_pc_folders", description: "Найти папки на локальных дисках Windows по точному имени.", parameters: { type: "object", properties: { name: { type: "string", description: "Имя папки, например 1" } }, required: ["name"] } },
  { name: "list_directory", description: "Показать содержимое указанной папки. Только чтение.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к папке Windows" } }, required: ["path"] } },
  { name: "read_text_file", description: "Прочитать текстовый файл размером до 1 МБ из рабочих папок Cosmos. Только чтение.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к текстовому файлу" } }, required: ["path"] } },
  { name: "open_file", description: "Открыть найденный документ в приложении Windows по умолчанию. Только файлы из рабочих папок Cosmos.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к файлу из результатов поиска" } }, required: ["path"] } },
  { name: "open_folder", description: "Открыть найденную папку в Проводнике Windows. Только папки из рабочих папок Cosmos.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к найденной папке" } }, required: ["path"] } },
  { name: "open_application", description: "Открыть разрешённую программу Windows: Блокнот, Калькулятор, Проводник, Edge или Chrome. Не запускает произвольные команды.", parameters: { type: "object", properties: { app: { type: "string", enum: ["notepad", "calculator", "explorer", "edge", "chrome"], description: "Идентификатор приложения" }, path: { type: "string", description: "Необязательный путь для открытия в Проводнике" } }, required: ["app"] } },
  { name: "read_browser_page", description: "Прочитать заголовок, адрес и видимый текст вкладки Microsoft Edge на выбранном разрешённом сайте. Только чтение: не нажимает кнопки и не отправляет формы.", parameters: { type: "object", properties: { site: { type: "string", enum: ["hh", "avito", "telegram", "vk", "github"], description: "Сайт, открытую вкладку которого нужно прочитать" } }, required: ["site"] } },
  { name: "open_browser_url", description: "Открыть конкретную ссылку на одном из разрешённых сайтов в соответствующей вкладке Edge. Разрешена только навигация по URL, без нажатия кнопок и отправки форм.", parameters: { type: "object", properties: { url: { type: "string", description: "Полная ссылка на вакансию или страницу на hh.ru либо avito.ru" } }, required: ["url"] } },
  { name: "open_website", description: "Открыть сайт в постоянном отдельном профиле Microsoft Edge Cosmos. Если Edge Cosmos уже запущен, обязательно используй существующую вкладку и перейди в ней по адресу; не создавай новое окно или вкладку. Разрешены только hh.ru, avito.ru, Telegram, vk.com и github.com. Авторизация пользователя сохраняется в профиле. Не нажимает кнопки и не отправляет формы.", parameters: { type: "object", properties: { url: { type: "string", description: "Адрес одного из пяти разрешённых сайтов" } }, required: ["url"] } },
  { name: "show_text_in_notepad", description: "Создать временный текстовый файл в папке Cosmos Assistant и открыть его в Блокноте. Подходит для демонстрации ввода текста без управления клавиатурой.", parameters: { type: "object", properties: { text: { type: "string", description: "Текст для отображения в Блокноте, не более 12000 символов" } }, required: ["text"] } }
];

function launchDetached(executable, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { detached: true, stdio: "ignore", windowsHide: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

function findEdgeExecutable() {
  const candidates = [
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "Application", "msedge.exe")
  ];
  return candidates.find(candidate => {
    try { return fs.statSync(candidate).isFile(); } catch { return false; }
  }) || "msedge.exe";
}

function normalizeAllowedUrl(input) {
  const raw = String(input || "").trim();
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error("Некорректный адрес сайта."); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Разрешены только HTTP/HTTPS адреса без встроенных логинов и паролей.");
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_BROWSER_HOSTS.has(host)) {
    throw new Error("Cosmos Assistant разрешён доступ только к hh.ru, Авито, Telegram, ВКонтакте и GitHub.");
  }
  return parsed.href;
}

async function openBrowserSite(input) {
  if (process.platform !== "win32") throw new Error("Браузерный профиль доступен только в Windows.");
  const targetUrl = normalizeAllowedUrl(input);
  await fs.promises.mkdir(BROWSER_PROFILE_DIR, { recursive: true });

  // Reuse an existing CDP page so repeated searches do not create new tabs/windows.
  let existing = [];
  try { existing = await edgeTargets(); } catch {}
  if (existing.length) {
    const target = existing[0];
    await edgeEvaluate(target, "location.href = " + JSON.stringify(targetUrl));
    return {
      success: true, url: targetUrl, reusedTab: true, profile: BROWSER_PROFILE_DIR,
      message: "Переход выполнен в уже открытой вкладке Edge Cosmos. Новая вкладка не создавалась."
    };
  }

  const edge = findEdgeExecutable();
  await launchDetached(edge, [
    "--user-data-dir=" + BROWSER_PROFILE_DIR,
    "--remote-debugging-port=9222",
    "--no-first-run",
    "--no-default-browser-check",
    targetUrl
  ]);
  return {
    success: true, url: targetUrl, reusedTab: false, profile: BROWSER_PROFILE_DIR,
    message: "Edge Cosmos запущен с одной вкладкой. Последующие переходы будут использовать её."
  };
}


async function edgeTargets() {
  const response = await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error("Edge CDP недоступен. Перезапусти Edge через Cosmos Assistant.");
  const targets = await response.json();
  return targets.filter(t => t.type === "page" && t.webSocketDebuggerUrl);
}

async function edgeEvaluate(target, expression) {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("Истекло время ожидания ответа Edge.")); }, 10000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({
      id, method: "Runtime.evaluate",
      params: { expression, returnByValue: true, awaitPromise: true }
    })));
    ws.addEventListener("message", event => {
      let packet;
      try { packet = JSON.parse(String(event.data)); } catch { return; }
      if (packet.id !== id) return;
      clearTimeout(timer);
      ws.close();
      if (packet.error) return reject(new Error(packet.error.message || "Ошибка DevTools."));
      const result = packet.result?.result;
      if (result?.subtype === "error") return reject(new Error(result.description || "Ошибка чтения страницы."));
      resolve(result?.value);
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Не удалось подключиться к вкладке Edge.")); });
  });
}

async function readActiveBrowserPage(site) {
  const targets = await edgeTargets();
  if (!targets.length) throw new Error("Не найдены открытые вкладки Edge.");

  const siteDomains = {
    hh: ["hh.ru"],
    avito: ["avito.ru"],
    telegram: ["telegram.org", "t.me"],
    vk: ["vk.com"],
    github: ["github.com"]
  };
  const domains = siteDomains[site];
  if (!domains) throw new Error("Выбран неизвестный сайт.");

  const matches = targets.filter(t => {
    if (t.type !== "page" || !t.url) return false;
    try {
      const host = new URL(t.url).hostname.toLowerCase().replace(/^www[.]/, "");
      return domains.some(domain => host === domain || host.endsWith("." + domain));
    } catch { return false; }
  });
  if (!matches.length) throw new Error(`Не найдена открытая вкладка выбранного сайта: ${site}.`);

  const target = matches[0];
  const expression = "({title:document.title,url:location.href,text:(document.body?.innerText||'').slice(0,20000),links:Array.from(document.querySelectorAll('a[href]')).map(a=>({title:(a.innerText||a.getAttribute('aria-label')||a.title||'').trim().replace(/\\s+/g,' ').slice(0,240),url:a.href})).filter(a=>a.title && /^https?:/.test(a.url)).slice(0,100)})";
  let page = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    page = await edgeEvaluate(target, expression);
    if (page && page.text && page.text.trim().length > 30) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!page || !page.text || page.text.trim().length <= 30) {
    throw new Error("Страница открыта, но текст не появился за 10 секунд. Возможно, сайт ещё загружается, показывает проверку или требует авторизации.");
  }
  return { ...page, text: page.text.slice(0, 20000), links: (page.links || []).slice(0, 100), message: "Текст страницы и ссылки прочитаны. Никакие кнопки не нажимались, формы не отправлялись." };
}

async function openBrowserUrl(input) {
  const raw = String(input || "").trim();
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error("Некорректная ссылка."); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("Разрешены только HTTP/HTTPS ссылки без логина и пароля.");
  const host = parsed.hostname.toLowerCase().replace(/^www[.]/, "");
  const allowed = [...ALLOWED_BROWSER_HOSTS].some(domain => host === domain || host.endsWith("." + domain));
  if (!allowed) throw new Error("Переход разрешён только на ранее разрешённые сайты.");
  const targets = await edgeTargets();
  const target = targets.find(t => { try { const h = new URL(t.url).hostname.toLowerCase(); return h === host || h.endsWith("." + host) || host.endsWith("." + h); } catch { return false; } });
  if (!target) throw new Error("Не найдена вкладка Edge нужного сайта. Сначала открой сайт кнопкой Cosmos Assistant.");
  await edgeEvaluate(target, "location.href = " + JSON.stringify(parsed.href));
  return { success: true, url: parsed.href, message: "Открыта выбранная ссылка. Никакие кнопки не нажимались, формы не отправлялись." };
}

async function executeLocalFunction(name, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Некорректные аргументы инструмента.");
  if (name === "search_pc_files") {
    const query = String(args.query || "").trim();
    if (!query || query.length > 100) throw new Error("Укажите поисковую фразу длиной до 100 символов.");
    return await searchFolders(query, false);
  }
  if (name === "search_pc_folders") {
    const folder = String(args.name || "").trim();
    if (!folder || folder.length > 100) throw new Error("Укажите имя папки длиной до 100 символов.");
    return await searchFolders(folder, true);
  }
  if (name === "list_directory") {
    const target = safePath(args.path);
    if (!isInsideSearchRoots(target)) throw new Error("Доступ разрешён только к рабочим папкам Cosmos.");
    const stat = await fs.promises.stat(target);
    if (!stat.isDirectory()) throw new Error("Указанный путь не является папкой.");
    const entries = await fs.promises.readdir(target, { withFileTypes: true });
    return { path: target, items: entries.slice(0, MAX_RESULTS).map(entry => {
      const full = path.join(target, entry.name);
      return { name: entry.name, path: full, type: entry.isDirectory() ? "directory" : "file", bytes: entry.isFile() ? safeSize(full) : null };
    }), truncated: entries.length > MAX_RESULTS };
  }
  if (name === "write_project_file") return await writeProjectFile(args.path, args.content);
  if (name === "read_text_file") {
    const target = safePath(args.path);
    if (!isInsideSearchRoots(target)) throw new Error("Доступ разрешён только к рабочим папкам Cosmos.");
    const stat = await fs.promises.stat(target);
    if (!stat.isFile()) throw new Error("Указанный путь не является файлом.");
    const extension = path.extname(target).toLowerCase();
    if (![".txt", ".md", ".csv", ".json", ".log", ".html", ".htm", ".js", ".ts", ".css", ".xml", ".yaml", ".yml"].includes(extension)) {
      throw new Error("Пока можно читать только текстовые файлы: TXT, MD, CSV, JSON, LOG, HTML, JS, TS, CSS, XML, YAML.");
    }
    if (stat.size > MAX_READ_BYTES) throw new Error("Файл больше 1 МБ.");
    return { path: target, bytes: stat.size, content: (await fs.promises.readFile(target, "utf8")).slice(0, MAX_TOOL_TEXT) };
  }
  if (name === "open_file") {
    if (process.platform !== "win32") throw new Error("Открытие файлов доступно только в Windows.");
    const target = safePath(args.path);
    if (!isInsideSearchRoots(target)) throw new Error("Открывать можно только файлы из рабочих папок Cosmos.");
    const stat = await fs.promises.stat(target);
    if (!stat.isFile()) throw new Error("Указанный путь не является файлом.");
    await launchDetached("explorer.exe", [target]);
    return { success: true, path: target, message: "Документ открыт в приложении Windows по умолчанию." };
  }
  if (name === "open_folder") {
    if (process.platform !== "win32") throw new Error("Открытие папок доступно только в Windows.");
    const target = safePath(args.path);
    if (!isInsideSearchRoots(target)) throw new Error("Открывать можно только папки из рабочих папок Cosmos.");
    const stat = await fs.promises.stat(target);
    if (!stat.isDirectory()) throw new Error("Указанный путь не является папкой.");
    await launchDetached("explorer.exe", [target]);
    return { success: true, path: target, message: "Папка открыта в Проводнике." };
  }
  if (name === "open_application") {
    if (process.platform !== "win32") throw new Error("Открытие приложений доступно только в Windows.");
    const app = String(args.app || "");
    const allowed = {
      notepad: "notepad.exe",
      calculator: "calc.exe",
      explorer: "explorer.exe",
      edge: "msedge.exe",
      chrome: "chrome.exe"
    };
    if (!Object.hasOwn(allowed, app)) throw new Error("Это приложение не входит в список разрешённых.");
    const extra = [];
    if (app === "explorer" && args.path) {
      const target = safePath(args.path);
      if (!isInsideSearchRoots(target)) throw new Error("Проводник можно открывать только в рабочих папках Cosmos.");
      await fs.promises.access(target);
      extra.push(target);
    }
    await launchDetached(allowed[app], extra);
    return { success: true, message: "Запущено приложение: " + app };
  }
  if (name === "read_browser_page") return await readActiveBrowserPage(args.site);
  if (name === "click_browser_element") return await clickBrowserElement(args.site, args.text, args.confirmed === true);
  if (name === "type_browser_text") return await typeBrowserText(args.site, args.field, args.text);
  if (name === "control_browser_media") return await controlBrowserMedia(args.site, args.action);
  if (name === "open_browser_url") return await openBrowserUrl(args.url);
  if (name === "open_website") return await openBrowserSite(args.url);
  if (name === "show_text_in_notepad") {
    if (process.platform !== "win32") throw new Error("Блокнот доступен только в Windows.");
    const content = String(args.text || "");
    if (!content.trim() || content.length > MAX_TOOL_TEXT) throw new Error("Текст должен содержать от 1 до 12000 символов.");
    const tempDir = path.join(DATA_DIR, "temp");
    await fs.promises.mkdir(tempDir, { recursive: true });
    const file = path.join(tempDir, "note-" + crypto.randomUUID() + ".txt");
    await fs.promises.writeFile(file, content, { encoding: "utf8", flag: "wx" });
    await launchDetached("notepad.exe", [file]);
    return { success: true, path: file, message: "Текстовый файл создан и открыт в Блокноте." };
  }
  throw new Error("Инструмент не разрешён: " + name);
}

async function requestProvider(messages, includeFunctions) {
  const authorization = await providerAuthorization(modelConfig.provider);
  const headers = { Authorization: authorization, "Content-Type": "application/json" };
  if (modelConfig.provider === "gigachat") headers["User-Agent"] = "CosmosAssistant/0.3";
  const payload = { model: modelConfig.model, messages, temperature: 0.3, stream: false };
  if (includeFunctions) {
    payload.functions = LOCAL_FUNCTIONS;
    payload.function_call = "auto";
  }
  const response = await fetch(providerUrl(modelConfig.provider, "/chat/completions"), {
    method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(90000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || data.message || ("Провайдер вернул HTTP " + response.status));
  return data;
}

async function runAssistantTurn(messages) {
  const transcript = messages.slice();
  const actions = [];
  let totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const data = await requestProvider(transcript, true);
    const choice = data.choices?.[0];
    const message = choice?.message || {};
    const usage = data.usage || {};
    totalUsage.prompt_tokens += Number(usage.prompt_tokens || 0);
    totalUsage.completion_tokens += Number(usage.completion_tokens || 0);
    totalUsage.total_tokens += Number(usage.total_tokens || 0);
    const call = message.function_call;
    if (choice?.finish_reason !== "function_call" || !call?.name) {
      return { text: message.content || "", model: data.model || modelConfig.model, usage: totalUsage, provider: modelConfig.provider, actions };
    }
    let args = call.arguments || {};
    if (typeof args === "string") {
      try { args = JSON.parse(args); } catch { args = {}; }
    }
    let result;
    try {
      result = await executeLocalFunction(call.name, args);
      actions.push({ name: call.name, ok: true, summary: result.message || call.name });
    } catch (error) {
      result = { error: error.message || "Инструмент завершился с ошибкой." };
      actions.push({ name: call.name, ok: false, summary: result.error });
    }
    transcript.push({
      role: "assistant", content: message.content || "",
      function_call: call,
      ...(message.functions_state_id ? { functions_state_id: message.functions_state_id } : {})
    });
    transcript.push({ role: "function", name: call.name, content: JSON.stringify(result) });
  }
  return { text: "Достигнут лимит последовательных действий за один запрос. Разбей задачу на несколько команд.", model: modelConfig.model, usage: totalUsage, provider: modelConfig.provider, actions };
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
      return send(res, 200, { ok: true, name: "Cosmos PC Bridge", version: "0.6.0",
        platform: process.platform, node: process.version, access: "limited-tools", roots: localRoots(),
        model: { provider: modelConfig.provider, configured: Boolean(modelConfig.apiKey), model: modelConfig.model } });
    }
    if (req.method === "GET" && url.pathname === "/api/drives") return send(res, 200, { drives: localRoots(), searchRoots: searchRoots() });
    if (req.method === "GET" && url.pathname === "/api/github-monitor/status") {
      return send(res, 200, githubMonitor.status());
    }
    if (req.method === "POST" && url.pathname === "/api/github-monitor/check") {
      return send(res, 200, await githubMonitor.checkNow());
    }
    if (req.method === "POST" && url.pathname === "/api/github-monitor/enabled") {
      const body = await readJson(req, 4000);
      return send(res, 200, githubMonitor.setEnabled(body.enabled === true));
    }
    if (req.method === "GET" && url.pathname === "/api/browser/status") {
      let profileExists = false;
      try { profileExists = (await fs.promises.readdir(BROWSER_PROFILE_DIR)).length > 0; } catch {}
      return send(res, 200, { profileExists, profilePath: BROWSER_PROFILE_DIR, allowedSites: Object.keys(BROWSER_SITES) });
    }
    if (req.method === "POST" && url.pathname === "/api/browser/open") {
      const body = await readJson(req, 4000);
      const site = String(body.site || "");
      if (!Object.hasOwn(BROWSER_SITES, site)) return send(res, 400, { error: "Выберите один из пяти разрешённых сайтов." });
      return send(res, 200, await openBrowserSite(BROWSER_SITES[site]));
    }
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
    if (req.method === "POST" && url.pathname === "/api/open-folder") {
      const body = await readJson(req, 4000);
      const target = safePath(body.path);
      if (!isInsideSearchRoots(target)) return send(res, 403, { error: "Открывать можно только папки из рабочих папок Cosmos." });
      const stat = await fs.promises.stat(target);
      if (!stat.isDirectory()) return send(res, 400, { error: "Указанный путь не является папкой." });
      await launchDetached("explorer.exe", [target]);
      return send(res, 200, { ok: true, path: target, message: "Папка открыта." });
    }
    if (req.method === "POST" && url.pathname === "/api/open-file") {
      const body = await readJson(req, 4000);
      const target = safePath(body.path);
      if (!isInsideSearchRoots(target)) return send(res, 403, { error: "Открывать можно только документы из рабочих папок Cosmos." });
      const stat = await fs.promises.stat(target);
      if (!stat.isFile()) return send(res, 400, { error: "Указанный путь не является файлом." });
      await launchDetached("explorer.exe", [target]);
      return send(res, 200, { ok: true, path: target, message: "Документ открыт." });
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
      if (!isInsideSearchRoots(target)) return send(res, 403, { error: "Чтение разрешено только в рабочих папках Cosmos." });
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
      const safeMessages = messages.map(m => {
        const role = ["system", "user", "assistant"].includes(m.role) ? m.role : "user";
        return { role, content: String(m.content || "").slice(0, 30000) };
      });
      const result = await runAssistantTurn(safeMessages);
      return send(res, 200, result);
    }
    return send(res, 404, { error: "Маршрут не найден." });
  } catch (error) {
    return send(res, 400, { error: error.message || "Ошибка операции." });
  }
});

githubMonitor.start();

server.listen(PORT, HOST, () => {
  console.log("");
  console.log("Cosmos PC Bridge запущен: http://" + HOST + ":" + PORT);
  console.log("Токен доступа (не публикуйте и не отправляйте его): " + token);
  console.log("Локальные файлы: чтение, поиск и редактирование внутри Git-проектов с резервными копиями.");
  console.log("Edge Cosmos: чтение страниц, безопасные клики, ввод текста и управление media.");
  console.log("Остановка: Ctrl+C.");
  console.log("");
});
