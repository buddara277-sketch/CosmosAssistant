"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");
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
const MAX_WRITE_BYTES = 256 * 1024;
const EDITABLE_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".json", ".html", ".htm", ".css", ".md", ".txt", ".bat", ".ps1", ".yml", ".yaml"]);
const MAX_RESULTS = 200;
const MAX_TOOL_ROUNDS = 12;
const MAX_TOOL_TEXT = 12000;
const MODEL_PROVIDERS = {
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", label: "OpenRouter" },
  siliconflow: { baseUrl: "https://api.siliconflow.cn/v1", label: "SiliconFlow" },
  gigachat: { baseUrl: "https://api.giga.chat/v1", label: "GigaChat" }
};
let modelConfig = { provider: "openrouter", model: "openrouter/free", apiKey: "" };
let gigaAccessToken = "";
let gigaAccessTokenExpiresAt = 0;
let activeBrowserTargetId = null;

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
    path.join(os.homedir(), "Documents"),
    path.join(os.homedir(), "Downloads"),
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
  { name: "write_project_file", description: "Создать или изменить текстовый файл внутри существующего Git-проекта в рабочих папках Cosmos. Перед перезаписью создаёт резервную копию. Разрешены только JS/JSON/HTML/CSS/Markdown/TXT/BAT/PS1/YAML.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "open_file", description: "Открыть найденный документ в приложении Windows по умолчанию. Только файлы из рабочих папок Cosmos.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к файлу из результатов поиска" } }, required: ["path"] } },
  { name: "open_folder", description: "Открыть найденную папку в Проводнике Windows. Только папки из рабочих папок Cosmos.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к найденной папке" } }, required: ["path"] } },
  { name: "open_application", description: "Открыть разрешённую программу Windows: Блокнот, Калькулятор, Проводник, Edge или Chrome. Не запускает произвольные команды.", parameters: { type: "object", properties: { app: { type: "string", enum: ["notepad", "calculator", "explorer", "edge", "chrome", "word", "excel", "powerpoint"], description: "Идентификатор приложения" }, path: { type: "string", description: "Необязательный путь для открытия в Проводнике" } }, required: ["app"] } },
  { name: "read_browser_page", description: "Прочитать заголовок, адрес, видимый текст и ссылки активной вкладки Edge. Используй current для любого открытого сайта либо название поддерживаемого сайта.", parameters: { type: "object", properties: { site: { type: "string", description: "current, hh, avito, telegram, vk, github или домен сайта" } }, required: ["site"] } },
  { name: "click_browser_element", description: "Нажать один видимый элемент по точной подписи на активном или выбранном сайте. Для отправки, публикации, отклика, удаления или оплаты confirmed=true только после явного подтверждения пользователя.", parameters: { type: "object", properties: { site: { type: "string", description: "current, hh, avito, telegram, vk, github или домен сайта" }, text: { type: "string" }, confirmed: { type: "boolean" } }, required: ["site", "text", "confirmed"] } },
  { name: "type_browser_text", description: "Ввести текст в видимое текстовое поле по точной подписи, placeholder, aria-label или name. Не поддерживает поля паролей и не отправляет форму.", parameters: { type: "object", properties: { site: { type: "string", description: "current, hh, avito, telegram, vk, github или домен сайта" }, field: { type: "string" }, text: { type: "string" } }, required: ["site", "field", "text"] } },
  { name: "control_browser_media", description: "Управлять воспроизведением видимого audio/video: play, pause или toggle.", parameters: { type: "object", properties: { site: { type: "string", description: "hh, avito, telegram, vk, github или current для активного сайта" }, action: { type: "string", enum: ["play", "pause", "toggle"] } }, required: ["site", "action"] } },
  { name: "search_internet", description: "Найти информацию в открытом интернете и вернуть заголовки, сниппеты и прямые ссылки.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "send_telegram_message", description: "Отправить сообщение в открытый чат Telegram только после отдельного явного подтверждения пользователя. Сверяет имя получателя с заголовком чата.", parameters: { type: "object", properties: { recipient: { type: "string" }, text: { type: "string" }, confirmed: { type: "boolean" } }, required: ["recipient", "text", "confirmed"] } },
  { name: "upload_browser_file", description: "Прикрепить файл из рабочих папок Cosmos к полю загрузки на открытом сайте. Не отправляет форму.", parameters: { type: "object", properties: { site: { type: "string" }, path: { type: "string" }, selector: { type: "string" } }, required: ["site", "path"] } },
  { name: "read_pc_document", description: "Прочитать текстовый документ или извлечь текст из DOCX/DOC, PDF, XLSX/XLS и PPTX/PPT на компьютере.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "create_or_edit_document", description: "Создать или полностью обновить TXT, MD или DOCX документ в рабочей папке. Для существующего файла создаёт резервную копию.", parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "create_presentation", description: "Создать презентацию PPTX из заголовка и набора слайдов в рабочей папке. Для существующего файла создаёт резервную копию. Требуется установленный Microsoft PowerPoint.", parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, slides: { type: "array", items: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] } } }, required: ["path", "title", "slides"] } },
  { name: "open_browser_url", description: "Открыть пользовательскую HTTP/HTTPS ссылку на публичный сайт в текущей вкладке Edge Cosmos. Новые вкладки не создаёт.", parameters: { type: "object", properties: { url: { type: "string", description: "Полная публичная ссылка" } }, required: ["url"] } },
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


function validatePublicUrl(input) {
  const raw=String(input||"").trim();let parsed;
  try{parsed=new URL(raw);}catch{throw new Error("Некорректный адрес сайта.");}
  if(!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error("Разрешены только HTTP/HTTPS адреса без встроенных логинов и паролей.");
  const host=parsed.hostname.toLowerCase().replace(/^\[|\]$/g,"").replace(/^www\./,"");
  if(!host||host==="localhost"||host.endsWith(".localhost")||host.endsWith(".local")||host.endsWith(".internal")||host.endsWith(".test")||!host.includes("."))throw new Error("Локальные и внутренние адреса запрещены.");
  const v=net.isIP(host);
  if(v===4){const p=host.split(".").map(Number),a=p[0],b=p[1];if(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===192&&b===0)||(a===192&&b===2)||(a===198&&(b===18||b===19||b===51))||(a===203&&b===0))throw new Error("Доступ к локальным, служебным и зарезервированным IP запрещён.");}
  if(v===6&&(host==="::1"||host==="::"||/^(fc|fd|fe8|fe9|fea|feb|ff)/i.test(host)||host.startsWith("::ffff:")))throw new Error("Доступ к локальным и служебным IPv6 адресам запрещён.");
  return parsed;
}
function normalizeAllowedUrl(input){return validatePublicUrl(input).href;}

async function openBrowserSite(input) {
async function openBrowserSite(input) {
  if (process.platform !== "win32") throw new Error("Браузерный профиль доступен только в Windows.");
  const targetUrl = normalizeAllowedUrl(input);
  await fs.promises.mkdir(BROWSER_PROFILE_DIR, { recursive: true });

  // Reuse the active page in the dedicated Cosmos CDP session; never create a new tab when one exists.
  let existing = [];
  try { existing = await edgeTargets(); } catch {}
  if (existing.length) {
    const target = existing.find(item => item.id === activeBrowserTargetId) || existing.find(item => { try { return ALLOWED_BROWSER_HOSTS.has(new URL(item.url).hostname.toLowerCase().replace(/^www[.]/, "")); } catch { return false; } }) || existing[0];
    activeBrowserTargetId = target.id;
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


async function edgeCommand(target,method,params={}) {
  return await new Promise((resolve,reject)=>{
    const ws=new WebSocket(target.webSocketDebuggerUrl),id=1;
    const timer=setTimeout(()=>{try{ws.close();}catch{}reject(new Error("Истекло время ожидания команды Edge."));},15000);
    ws.addEventListener("open",()=>ws.send(JSON.stringify({id,method,params})));
    ws.addEventListener("message",event=>{let packet;try{packet=JSON.parse(String(event.data));}catch{return;}if(packet.id!==id)return;clearTimeout(timer);ws.close();if(packet.error)return reject(new Error(packet.error.message||"Ошибка DevTools."));resolve(packet.result||{});});
    ws.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("Не удалось подключиться к Edge."));});
  });
}

async function readActiveBrowserPage(site) {
  const target=await activeSiteTarget(site||"current");
  const expression="({title:document.title,url:location.href,text:(document.body?.innerText||'').slice(0,20000),links:Array.from(document.querySelectorAll('a[href]')).map(a=>({title:(a.innerText||a.getAttribute('aria-label')||a.title||'').trim().replace(/\\\\s+/g,' ').slice(0,240),url:a.href})).filter(a=>a.title&&/^https?:/.test(a.url)).slice(0,100)})";
  let page=null;
  for(let i=0;i<10;i++){page=await edgeEvaluate(target,expression);if(page&&page.text&&page.text.trim().length>30)break;await new Promise(r=>setTimeout(r,1000));}
  if(!page||!page.text||page.text.trim().length<=30)throw new Error("Текст страницы не появился за 10 секунд. Возможно, сайт загружается или требует авторизации.");
  return {...page,text:page.text.slice(0,20000),links:(page.links||[]).slice(0,100),message:"Прочитаны заголовок, текст и ссылки активной страницы."};
}
async function openBrowserUrl(input) {
  const parsed=validatePublicUrl(input),targets=await edgeTargets();
  const target=targets.find(t=>t.id===activeBrowserTargetId)||targets.find(t=>{try{return ["http:","https:"].includes(new URL(t.url).protocol);}catch{return false;}});
  if(!target)throw new Error("Не найдена активная вкладка Edge Cosmos. Сначала открой Edge кнопкой Cosmos Assistant.");
  activeBrowserTargetId=target.id;
  await edgeEvaluate(target,"location.href = "+JSON.stringify(parsed.href));
  return {success:true,url:parsed.href,message:"Открыта ссылка в активной вкладке Edge Cosmos. Новая вкладка не создавалась."};
}

function findGitProjectRoot(target) {
function findGitProjectRoot(target) {
  let current = path.dirname(target);
  while (true) {
    if (!isInsideSearchRoots(current)) throw new Error("Путь находится вне рабочих папок Cosmos.");
    try { const marker = fs.lstatSync(path.join(current, ".git")); if (marker.isDirectory() || marker.isFile()) return current; } catch {}
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error("Изменять можно только файлы внутри существующего Git-проекта.");
}
async function writeProjectFile(inputPath, inputContent) {
  if (typeof inputContent !== "string") throw new Error("Содержимое файла должно быть текстом.");
  if (Buffer.byteLength(inputContent, "utf8") > MAX_WRITE_BYTES) throw new Error("Размер нового файла превышает 256 КБ.");
  const target = safePath(inputPath), ext = path.extname(target).toLowerCase();
  if (!EDITABLE_EXTENSIONS.has(ext)) throw new Error("Этот тип файла нельзя редактировать через Cosmos Assistant.");
  const root = findGitProjectRoot(target), rootReal = await fs.promises.realpath(root), parentReal = await fs.promises.realpath(path.dirname(target));
  const rel = path.relative(rootReal, parentReal);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error("Папка файла выходит за пределы Git-проекта.");
  let old = null;
  try {
    const st = await fs.promises.lstat(target);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error("Можно изменять только обычные файлы.");
    if (st.size > MAX_WRITE_BYTES) throw new Error("Исходный файл больше 256 КБ.");
    old = await fs.promises.readFile(target);
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (ext === ".json") { try { JSON.parse(inputContent); } catch (e) { throw new Error("JSON не прошёл проверку: " + e.message); } }
  if ([".js",".cjs",".mjs"].includes(ext)) {
    const checkFile = path.join(DATA_DIR, "check-" + crypto.randomUUID() + ext);
    try {
      await fs.promises.writeFile(checkFile, inputContent, {encoding:"utf8",flag:"wx"});
      const check = spawnSync(process.execPath, ["--check",checkFile], {encoding:"utf8",timeout:15000,windowsHide:true});
      if (check.error) throw check.error;
      if (check.status !== 0) throw new Error((check.stderr || check.stdout || "Ошибка синтаксиса JavaScript").trim().slice(0,2000));
    } finally { await fs.promises.rm(checkFile,{force:true}).catch(()=>{}); }
  }
  const backupDir = path.join(DATA_DIR,"backups");
  await fs.promises.mkdir(backupDir,{recursive:true});
  let backupPath = null;
  if (old) {
    const stamp = new Date().toISOString().replace(/[:.]/g,"-");
    backupPath = path.join(backupDir,stamp+"-"+crypto.randomUUID().slice(0,8)+"-"+path.basename(target).replace(/[^a-zA-Z0-9._-]/g,"_")+".bak");
    await fs.promises.writeFile(backupPath,old,{flag:"wx"});
  }
  const temp = path.join(path.dirname(target),"."+path.basename(target)+"."+crypto.randomUUID()+".tmp");
  try { await fs.promises.writeFile(temp,inputContent,{encoding:"utf8",flag:"wx"}); await fs.promises.rename(temp,target); }
  catch(e) { await fs.promises.rm(temp,{force:true}).catch(()=>{}); throw e; }
  return {success:true,path:target,projectRoot:root,backupPath,bytes:Buffer.byteLength(inputContent,"utf8"),message:backupPath ? "Файл обновлён. Резервная копия: "+backupPath : "Новый файл создан внутри Git-проекта."};
}
function siteDomains(site) {
  const map={hh:["hh.ru"],avito:["avito.ru"],telegram:["telegram.org","t.me","web.telegram.org"],vk:["vk.com"],github:["github.com"]};
  if(map[site])return map[site];if(site==="current")return null;
  const host=String(site||"").toLowerCase().replace(/^www\./,"");
  if(/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host))return [host];
  return null;
}
async function activeSiteTarget(site) {
  const domains=siteDomains(site),tabs=await edgeTargets();
  if(site==="current"){const t=tabs.find(x=>x.id===activeBrowserTargetId)||tabs.find(x=>{try{return ["http:","https:"].includes(new URL(x.url).protocol);}catch{return false;}});if(!t)throw new Error("Не найдена активная вкладка Edge Cosmos.");validatePublicUrl(t.url);activeBrowserTargetId=t.id;return t;}
  if(!domains)throw new Error("Укажи current, поддерживаемый сайт или домен.");
  const matches=tabs.filter(t=>{try{const h=new URL(t.url).hostname.toLowerCase().replace(/^www\./,"");return domains.some(d=>h===d||h.endsWith("."+d));}catch{return false;}});
  const t=matches.find(x=>x.id===activeBrowserTargetId)||matches[0];if(!t)throw new Error("Не найдена активная вкладка сайта: "+site+".");activeBrowserTargetId=t.id;return t;
}

async function clickBrowserElement(site,text,confirmed) {
async function clickBrowserElement(site,text,confirmed) {
  const label=String(text||"").trim();
  if(!label||label.length>200) throw new Error("Укажи точную подпись элемента (до 200 символов).");
  const target=await activeSiteTarget(site);
  const action=function(wanted,approved) {
    const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase();
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const nodes=[...document.querySelectorAll("button,a,[role='button'],[role='link'],input[type='button'],input[type='submit']")].filter(visible);
    const found=nodes.filter(el=>[el.innerText,el.getAttribute("aria-label"),el.getAttribute("title"),el.value].some(v=>norm(v)===norm(wanted)));
    if(!found.length)return {ok:false,error:"Не найден видимый элемент с точной подписью: "+wanted};
    if(found.length>1)return {ok:false,error:"Найдено несколько совпадений; уточни подпись."};
    const el=found[0],txt=[el.innerText,el.getAttribute("aria-label"),el.title,el.value].filter(Boolean).join(" ");
    const risky=/(отправ|опубликов|публикац|удал|купить|оплат|плат[её]ж|отклик|применить|подтверд|заказать|send|publish|delete|remove|buy|pay|checkout|apply|submit|confirm)/i.test(txt);
    const submit=el.matches("input[type='submit'],button[type='submit']");
    if((risky||submit)&&!approved)return {ok:false,error:"Это действие требует отдельного подтверждения пользователя."};
    if(el.tagName==="A"&&el.href){let u;try{u=new URL(el.href);}catch{return {ok:false,error:"Некорректная ссылка."};}
      try{validatePublicUrl(u.href);}catch{return {ok:false,error:"Переход на локальный или недопустимый адрес запрещён."};}}
    el.click();return {ok:true,message:"Нажат элемент: "+txt.slice(0,180)};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(label)+","+(confirmed===true?"true":"false")+")");
  if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось нажать элемент.");
  return result;
}
async function typeBrowserText(site,field,value) {
  const label=String(field||"").trim(),content=String(value==null?"":value);
  if(!label||label.length>200)throw new Error("Укажи точную подпись или placeholder поля.");
  if(content.length>12000)throw new Error("Текст превышает 12000 символов.");
  const target=await activeSiteTarget(site);
  const action=function(wanted,text) {
    const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase();
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const fields=[...document.querySelectorAll("input:not([type='password']):not([type='hidden']):not([type='file']),textarea,[contenteditable='true']")].filter(visible);
    const found=fields.filter(el=>{const labels=el.labels?[...el.labels].map(x=>x.innerText).join(" "):"";return [el.getAttribute("placeholder"),el.getAttribute("aria-label"),el.getAttribute("name"),el.getAttribute("title"),labels].some(v=>norm(v)===norm(wanted));});
    if(!found.length)return {ok:false,error:"Не найдено видимое текстовое поле с такой подписью."};
    if(found.length>1)return {ok:false,error:"Найдено несколько полей с такой подписью."};
    const el=found[0];if(el.disabled||el.readOnly||el.getAttribute("aria-disabled")==="true")return {ok:false,error:"Поле недоступно для ввода."};
    el.focus();
    if(el.isContentEditable){el.textContent=text;el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}
    else {const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(setter)setter.call(el,text);else el.value=text;el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));}
    return {ok:true,message:"Текст введён в поле «"+wanted+"». Форма не отправлялась."};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(label)+","+JSON.stringify(content)+")");
  if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось ввести текст.");
  return result;
}
async function controlBrowserMedia(site,mode) {
  if(!["play","pause","toggle"].includes(mode))throw new Error("Разрешены только play, pause и toggle.");
  const target=await activeSiteTarget(site);
  const action=function(mode) {
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const list=[...document.querySelectorAll("video,audio")].filter(visible).sort((a,b)=>(b.getBoundingClientRect().width*b.getBoundingClientRect().height)-(a.getBoundingClientRect().width*a.getBoundingClientRect().height));
    if(!list.length)return {ok:false,error:"На вкладке не найден видимый audio/video элемент."};
    const el=list[0],play=mode==="play"||(mode==="toggle"&&el.paused);
    if(play)return Promise.resolve(el.play()).then(()=>({ok:true,message:"Воспроизведение запущено."}),e=>({ok:false,error:"Браузер не разрешил запуск: "+(e&&e.message?e.message:"ошибка")}));
    el.pause();return {ok:true,message:"Воспроизведение остановлено."};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(mode)+")");
  if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось управлять воспроизведением.");
  return result;
}


function decodeHtml(value){return String(value||"").replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));}
async function searchInternet(query){
 const q=String(query||"").trim();if(!q||q.length>300)throw new Error("Поисковый запрос должен содержать от 1 до 300 символов.");
 const response=await fetch("https://html.duckduckgo.com/html/?q="+encodeURIComponent(q),{headers:{"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"},signal:AbortSignal.timeout(25000)});
 if(!response.ok)throw new Error("Поиск в интернете вернул HTTP "+response.status+".");
 const html=(await response.text()).slice(0,1500000),results=[],re=/<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
 for(const m of html.matchAll(re)){let href=decodeHtml(m[1]),title=decodeHtml(m[2].replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim());try{const u=new URL(href,"https://duckduckgo.com");if(u.hostname.includes("duckduckgo.com")&&u.searchParams.has("uddg"))href=u.searchParams.get("uddg");const valid=validatePublicUrl(href);if(!title||results.some(x=>x.url===valid.href))continue;results.push({title,url:valid.href});}catch{}if(results.length>=12)break;}
 for(const item of results){const idx=html.indexOf(item.title);if(idx>=0){const tail=html.slice(idx,idx+1800),snip=tail.match(/class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);if(snip)item.snippet=decodeHtml(snip[1].replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim());}}
 return {query:q,results,message:results.length?"Найдены открытые веб-результаты. Для проверки фактов открой и прочитай первоисточники.":"Поисковая система не вернула распознаваемые результаты; уточни запрос или открой сайт напрямую."};
}
async function runPowerShellTask(script,payload){
 if(process.platform!=="win32")throw new Error("Операции с Office доступны только в Windows.");
 const id=crypto.randomUUID(),scriptPath=path.join(DATA_DIR,"task-"+id+".ps1"),payloadPath=path.join(DATA_DIR,"task-"+id+".json");
 await fs.promises.writeFile(scriptPath,script,{encoding:"utf8",flag:"wx"});await fs.promises.writeFile(payloadPath,JSON.stringify(payload),{encoding:"utf8",flag:"wx"});
 try{const output=await new Promise((resolve,reject)=>{const child=spawn("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-STA","-ExecutionPolicy","Bypass","-File",scriptPath,payloadPath],{windowsHide:true});let stdout="",stderr="",settled=false;const timer=setTimeout(()=>{if(!settled){settled=true;child.kill();reject(new Error("Превышено время выполнения задачи Office (120 секунд)."));}},120000);child.stdout.on("data",c=>{stdout+=c.toString("utf8");if(stdout.length>4000000)child.kill();});child.stderr.on("data",c=>{stderr+=c.toString("utf8");if(stderr.length>200000)child.kill();});child.on("error",e=>{if(settled)return;settled=true;clearTimeout(timer);reject(e);});child.on("close",code=>{if(settled)return;settled=true;clearTimeout(timer);if(code!==0)return reject(new Error((stderr||stdout||"PowerShell завершился с ошибкой.").trim().slice(0,2500)));resolve(stdout.trim());});});const line=output.split(/\r?\n/).filter(x=>x.trim()).pop();if(!line)throw new Error("Office не вернул результат.");try{return JSON.parse(line.replace(/^\uFEFF/,""));}catch{throw new Error("Не удалось разобрать результат Office: "+line.slice(0,1000));}}
 finally{await fs.promises.rm(scriptPath,{force:true}).catch(()=>{});await fs.promises.rm(payloadPath,{force:true}).catch(()=>{});}
}
async function prepareWorkingOutput(inputPath,extensions){
 const target=safePath(inputPath),ext=path.extname(target).toLowerCase();if(!extensions.includes(ext))throw new Error("Разрешённые форматы: "+extensions.join(", "));
 const parent=path.dirname(target);if(!isInsideSearchRoots(parent))throw new Error("Создавать документы можно только внутри рабочих папок Cosmos.");await fs.promises.mkdir(parent,{recursive:true});const realParent=await fs.promises.realpath(parent);if(!isInsideSearchRoots(realParent))throw new Error("Папка назначения выходит за пределы рабочих каталогов.");
 let backupPath=null;try{const st=await fs.promises.lstat(target);if(st.isSymbolicLink()||!st.isFile())throw new Error("Целевой путь уже существует и не является обычным файлом.");const dir=path.join(DATA_DIR,"backups");await fs.promises.mkdir(dir,{recursive:true});backupPath=path.join(dir,new Date().toISOString().replace(/[:.]/g,"-")+"-"+crypto.randomUUID().slice(0,8)+"-"+path.basename(target)+".bak");await fs.promises.copyFile(target,backupPath);}catch(e){if(e.code!=="ENOENT")throw e;}
 return {target,ext,backupPath};
}
const READ_OFFICE_SCRIPT="[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$ErrorActionPreference='Stop'\n$p=Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json\n$ext=[IO.Path]::GetExtension($p.path).ToLowerInvariant()\n$text=''\nswitch($ext){\n {$_ -in '.docx','.doc','.rtf','.pdf'} {$word=$null;$doc=$null;try{$word=New-Object -ComObject Word.Application;$word.Visible=$false;$word.DisplayAlerts=0;$doc=$word.Documents.Open($p.path,$false,$true,$false);$text=$doc.Content.Text}finally{if($doc){$doc.Close($false)};if($word){$word.Quit()}}}\n {$_ -in '.pptx','.ppt'} {$app=$null;$pres=$null;$parts=New-Object System.Collections.Generic.List[string];try{$app=New-Object -ComObject PowerPoint.Application;$pres=$app.Presentations.Open($p.path,$true,$false,$false);foreach($slide in $pres.Slides){$parts.Add('СЛАЙД '+$slide.SlideNumber);foreach($shape in $slide.Shapes){try{if($shape.HasTextFrame -and $shape.TextFrame.HasText){$parts.Add($shape.TextFrame.TextRange.Text)}}catch{}}}}finally{if($pres){$pres.Close()};if($app){$app.Quit()}};$text=$parts -join [Environment]::NewLine}\n {$_ -in '.xlsx','.xls'} {$app=$null;$book=$null;$parts=New-Object System.Collections.Generic.List[string];try{$app=New-Object -ComObject Excel.Application;$app.Visible=$false;$app.DisplayAlerts=$false;$book=$app.Workbooks.Open($p.path,0,$true);foreach($sheet in $book.Worksheets){$parts.Add('ЛИСТ '+$sheet.Name);$used=$sheet.UsedRange;$rows=[Math]::Min($used.Rows.Count,250);$cols=[Math]::Min($used.Columns.Count,40);for($r=1;$r -le $rows;$r++){$cells=New-Object System.Collections.Generic.List[string];for($c=1;$c -le $cols;$c++){$v=[string]$used.Cells.Item($r,$c).Text;if($v){$cells.Add($v)}};if($cells.Count){$parts.Add($cells -join ' | ')}}}}finally{if($book){$book.Close($false)};if($app){$app.Quit()}};$text=$parts -join [Environment]::NewLine}\n default{throw 'Формат не поддерживается.'}\n}\n$result=@{path=$p.path;content=$text.Substring(0,[Math]::Min($text.Length,45000))}\n[Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 8))";
const CREATE_WORD_SCRIPT="[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$ErrorActionPreference='Stop'\n$p=Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json\n$word=$null;$doc=$null\ntry{\n $word=New-Object -ComObject Word.Application;$word.Visible=$false;$word.DisplayAlerts=0\n if(Test-Path -LiteralPath $p.path){$doc=$word.Documents.Open($p.path,$false,$false,$false);$doc.Content.Delete()}else{$doc=$word.Documents.Add()}\n $sel=$word.Selection\n if($p.title){$sel.Style='Title';$sel.TypeText([string]$p.title);$sel.TypeParagraph()}\n foreach($line in ([string]$p.content -split '[\\r\\n]+')){\n  if($line -match '^# (.+);
const CREATE_PPT_SCRIPT="[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$ErrorActionPreference='Stop'\n$p=Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json\n$app=$null;$pres=$null\ntry{\n $app=New-Object -ComObject PowerPoint.Application;$app.Visible=-1;$pres=$app.Presentations.Add()\n $first=$pres.Slides.Add(1,1);$first.Shapes.Title.TextFrame.TextRange.Text=[string]$p.title\n try{$first.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text='Подготовлено Cosmos Assistant'}catch{}\n foreach($item in $p.slides){$slide=$pres.Slides.Add($pres.Slides.Count+1,2);$slide.Shapes.Title.TextFrame.TextRange.Text=[string]$item.title;$body=$slide.Shapes.Placeholders.Item(2).TextFrame.TextRange;$body.Text=[string]$item.body;$body.Font.Size=22}\n $pres.SaveAs($p.path,24)\n}\nfinally{if($pres){$pres.Close()};if($app){$app.Quit()}}\n[Console]::WriteLine((ConvertTo-Json -InputObject @{success=$true;path=$p.path;slides=$p.slides.Count} -Compress))";
async function readPcDocument(inputPath){
 const target=safePath(inputPath);if(!isInsideSearchRoots(target))throw new Error("Читать документы можно только в рабочих папках Cosmos.");const st=await fs.promises.stat(target);if(!st.isFile())throw new Error("Путь не является файлом.");const ext=path.extname(target).toLowerCase(),textExt=[".txt",".md",".csv",".json",".log",".html",".htm",".js",".ts",".css",".xml",".yaml",".yml"];
 if(textExt.includes(ext)){if(st.size>MAX_READ_BYTES)throw new Error("Текстовый файл больше 1 МБ.");return {path:target,content:(await fs.promises.readFile(target,"utf8")).slice(0,45000),message:"Текстовый файл прочитан."};}
 if(![".docx",".doc",".rtf",".pdf",".xlsx",".xls",".pptx",".ppt"].includes(ext))throw new Error("Формат пока не поддерживается для извлечения текста.");if(st.size>20*1024*1024)throw new Error("Файл больше 20 МБ.");return await runPowerShellTask(READ_OFFICE_SCRIPT,{path:target});
}
async function createOrEditDocument(inputPath,title,content){
 if(typeof content!=="string"||!content.trim()||content.length>100000)throw new Error("Текст документа должен содержать от 1 до 100000 символов.");const info=await prepareWorkingOutput(inputPath,[".docx",".txt",".md"]);
 if(info.ext===".docx")await runPowerShellTask(CREATE_WORD_SCRIPT,{path:info.target,title:String(title||"").slice(0,300),content});
 else{const body=(title?String(title)+"\n\n":"")+content,temp=info.target+"."+crypto.randomUUID()+".tmp";await fs.promises.writeFile(temp,body,{encoding:"utf8",flag:"wx"});await fs.promises.rename(temp,info.target);}
 return {success:true,path:info.target,backupPath:info.backupPath,message:(info.backupPath?"Документ обновлён; резервная копия: "+info.backupPath:"Документ создан: "+info.target)};
}
async function createPresentation(inputPath,title,slides){
 if(!Array.isArray(slides)||slides.length<1||slides.length>30)throw new Error("Презентация должна содержать от 1 до 30 слайдов.");const normalized=slides.map((x,i)=>({title:String(x.title||("Слайд "+(i+1))).slice(0,200),body:String(x.body||"").slice(0,3500)}));if(normalized.reduce((n,x)=>n+x.title.length+x.body.length,0)>50000)throw new Error("Слишком большой объём текста презентации.");
 const info=await prepareWorkingOutput(inputPath,[".pptx"]),result=await runPowerShellTask(CREATE_PPT_SCRIPT,{path:info.target,title:String(title||"Презентация").slice(0,250),slides:normalized});return {...result,backupPath:info.backupPath,message:"Презентация PowerPoint создана: "+info.target+(info.backupPath?"; резервная копия: "+info.backupPath:"")};
}
async function uploadBrowserFile(site,inputPath,selector){
 const target=await activeSiteTarget(site||"current"),file=safePath(inputPath);if(!isInsideSearchRoots(file))throw new Error("Прикреплять можно только файлы из рабочих папок Cosmos.");const st=await fs.promises.lstat(file);if(st.isSymbolicLink()||!st.isFile())throw new Error("Выбранный путь не является обычным файлом.");if(st.size>25*1024*1024)throw new Error("Файл больше 25 МБ.");
 const css=String(selector||"input[type=file]").trim();if(!css||css.length>300)throw new Error("Некорректный CSS-селектор поля файла.");const doc=await edgeCommand(target,"DOM.getDocument",{depth:-1,pierce:true}),found=await edgeCommand(target,"DOM.querySelectorAll",{nodeId:doc.root.nodeId,selector:css});if(!found.nodeIds||found.nodeIds.length!==1)throw new Error(found.nodeIds&&found.nodeIds.length?"На странице несколько полей загрузки; укажи selector конкретного поля.":"Поле загрузки файла не найдено.");await edgeCommand(target,"DOM.setFileInputFiles",{nodeId:found.nodeIds[0],files:[file]});return {success:true,path:file,message:"Файл прикреплён к полю загрузки. Форма не отправлялась."};
}
async function sendTelegramMessage(recipient,message,confirmed){
 const who=String(recipient||"").trim(),body=String(message||"");if(!who||who.length>160||!body.trim()||body.length>12000)throw new Error("Укажи получателя и текст сообщения (до 12000 символов).");if(confirmed!==true)throw new Error("Сообщение не отправлено. Сначала покажи пользователю получателя и полный текст и запроси подтверждение.");
 const target=await activeSiteTarget("telegram"),action=function(recipient,text){const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase(),header=[...document.querySelectorAll("header,[class*='chat-info'],[class*='ChatInfo']")].map(x=>x.innerText||"").join(" "),title=document.title||"";if(!norm(header+" "+title).includes(norm(recipient)))return {ok:false,error:"Имя получателя не совпадает с заголовком открытого чата. Ничего не отправлено."};const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};const fields=[...document.querySelectorAll(".input-message-input,[contenteditable='true'],textarea")].filter(visible).filter(el=>!/(search|поиск)/i.test((el.getAttribute("placeholder")||"")+" "+(el.getAttribute("aria-label")||"")+" "+(el.className||"")));if(fields.length!==1)return {ok:false,error:"Не удалось однозначно определить поле сообщения. Ничего не отправлено."};const field=fields[0];field.focus();if(field.isContentEditable){field.textContent=text;field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}else{const proto=field.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(setter)setter.call(field,text);else field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));}const buttons=[...document.querySelectorAll("button,[role='button']")].filter(visible),send=buttons.filter(el=>[el.getAttribute("aria-label"),el.getAttribute("title"),el.innerText].some(v=>/^(send|отправить)$/i.test(String(v||"").trim())));if(send.length!==1)return {ok:false,error:"Текст подготовлен в поле, но кнопка отправки не найдена однозначно. Сообщение не отправлено."};send[0].click();return {ok:true,message:"Сообщение отправлено в чат: "+recipient};};
 const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(who)+","+JSON.stringify(body)+")");if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось отправить сообщение.");return result;
}
){$sel.Style='Heading 1';$sel.TypeText($Matches[1])}\n  elseif($line -match '^## (.+);
const CREATE_PPT_SCRIPT=__PPT_SCRIPT__;
async function readPcDocument(inputPath){
 const target=safePath(inputPath);if(!isInsideSearchRoots(target))throw new Error("Читать документы можно только в рабочих папках Cosmos.");const st=await fs.promises.stat(target);if(!st.isFile())throw new Error("Путь не является файлом.");const ext=path.extname(target).toLowerCase(),textExt=[".txt",".md",".csv",".json",".log",".html",".htm",".js",".ts",".css",".xml",".yaml",".yml"];
 if(textExt.includes(ext)){if(st.size>MAX_READ_BYTES)throw new Error("Текстовый файл больше 1 МБ.");return {path:target,content:(await fs.promises.readFile(target,"utf8")).slice(0,45000),message:"Текстовый файл прочитан."};}
 if(![".docx",".doc",".rtf",".pdf",".xlsx",".xls",".pptx",".ppt"].includes(ext))throw new Error("Формат пока не поддерживается для извлечения текста.");if(st.size>20*1024*1024)throw new Error("Файл больше 20 МБ.");return await runPowerShellTask(READ_OFFICE_SCRIPT,{path:target});
}
async function createOrEditDocument(inputPath,title,content){
 if(typeof content!=="string"||!content.trim()||content.length>100000)throw new Error("Текст документа должен содержать от 1 до 100000 символов.");const info=await prepareWorkingOutput(inputPath,[".docx",".txt",".md"]);
 if(info.ext===".docx")await runPowerShellTask(CREATE_WORD_SCRIPT,{path:info.target,title:String(title||"").slice(0,300),content});
 else{const body=(title?String(title)+"\n\n":"")+content,temp=info.target+"."+crypto.randomUUID()+".tmp";await fs.promises.writeFile(temp,body,{encoding:"utf8",flag:"wx"});await fs.promises.rename(temp,info.target);}
 return {success:true,path:info.target,backupPath:info.backupPath,message:(info.backupPath?"Документ обновлён; резервная копия: "+info.backupPath:"Документ создан: "+info.target)};
}
async function createPresentation(inputPath,title,slides){
 if(!Array.isArray(slides)||slides.length<1||slides.length>30)throw new Error("Презентация должна содержать от 1 до 30 слайдов.");const normalized=slides.map((x,i)=>({title:String(x.title||("Слайд "+(i+1))).slice(0,200),body:String(x.body||"").slice(0,3500)}));if(normalized.reduce((n,x)=>n+x.title.length+x.body.length,0)>50000)throw new Error("Слишком большой объём текста презентации.");
 const info=await prepareWorkingOutput(inputPath,[".pptx"]),result=await runPowerShellTask(CREATE_PPT_SCRIPT,{path:info.target,title:String(title||"Презентация").slice(0,250),slides:normalized});return {...result,backupPath:info.backupPath,message:"Презентация PowerPoint создана: "+info.target+(info.backupPath?"; резервная копия: "+info.backupPath:"")};
}
async function uploadBrowserFile(site,inputPath,selector){
 const target=await activeSiteTarget(site||"current"),file=safePath(inputPath);if(!isInsideSearchRoots(file))throw new Error("Прикреплять можно только файлы из рабочих папок Cosmos.");const st=await fs.promises.lstat(file);if(st.isSymbolicLink()||!st.isFile())throw new Error("Выбранный путь не является обычным файлом.");if(st.size>25*1024*1024)throw new Error("Файл больше 25 МБ.");
 const css=String(selector||"input[type=file]").trim();if(!css||css.length>300)throw new Error("Некорректный CSS-селектор поля файла.");const doc=await edgeCommand(target,"DOM.getDocument",{depth:-1,pierce:true}),found=await edgeCommand(target,"DOM.querySelectorAll",{nodeId:doc.root.nodeId,selector:css});if(!found.nodeIds||found.nodeIds.length!==1)throw new Error(found.nodeIds&&found.nodeIds.length?"На странице несколько полей загрузки; укажи selector конкретного поля.":"Поле загрузки файла не найдено.");await edgeCommand(target,"DOM.setFileInputFiles",{nodeId:found.nodeIds[0],files:[file]});return {success:true,path:file,message:"Файл прикреплён к полю загрузки. Форма не отправлялась."};
}
async function sendTelegramMessage(recipient,message,confirmed){
 const who=String(recipient||"").trim(),body=String(message||"");if(!who||who.length>160||!body.trim()||body.length>12000)throw new Error("Укажи получателя и текст сообщения (до 12000 символов).");if(confirmed!==true)throw new Error("Сообщение не отправлено. Сначала покажи пользователю получателя и полный текст и запроси подтверждение.");
 const target=await activeSiteTarget("telegram"),action=function(recipient,text){const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase(),header=[...document.querySelectorAll("header,[class*='chat-info'],[class*='ChatInfo']")].map(x=>x.innerText||"").join(" "),title=document.title||"";if(!norm(header+" "+title).includes(norm(recipient)))return {ok:false,error:"Имя получателя не совпадает с заголовком открытого чата. Ничего не отправлено."};const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};const fields=[...document.querySelectorAll(".input-message-input,[contenteditable='true'],textarea")].filter(visible).filter(el=>!/(search|поиск)/i.test((el.getAttribute("placeholder")||"")+" "+(el.getAttribute("aria-label")||"")+" "+(el.className||"")));if(fields.length!==1)return {ok:false,error:"Не удалось однозначно определить поле сообщения. Ничего не отправлено."};const field=fields[0];field.focus();if(field.isContentEditable){field.textContent=text;field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}else{const proto=field.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(setter)setter.call(field,text);else field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));}const buttons=[...document.querySelectorAll("button,[role='button']")].filter(visible),send=buttons.filter(el=>[el.getAttribute("aria-label"),el.getAttribute("title"),el.innerText].some(v=>/^(send|отправить)$/i.test(String(v||"").trim())));if(send.length!==1)return {ok:false,error:"Текст подготовлен в поле, но кнопка отправки не найдена однозначно. Сообщение не отправлено."};send[0].click();return {ok:true,message:"Сообщение отправлено в чат: "+recipient};};
 const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(who)+","+JSON.stringify(body)+")");if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось отправить сообщение.");return result;
}
){$sel.Style='Heading 2';$sel.TypeText($Matches[1])}\n  elseif($line -match '^- (.+);
const CREATE_PPT_SCRIPT=__PPT_SCRIPT__;
async function readPcDocument(inputPath){
 const target=safePath(inputPath);if(!isInsideSearchRoots(target))throw new Error("Читать документы можно только в рабочих папках Cosmos.");const st=await fs.promises.stat(target);if(!st.isFile())throw new Error("Путь не является файлом.");const ext=path.extname(target).toLowerCase(),textExt=[".txt",".md",".csv",".json",".log",".html",".htm",".js",".ts",".css",".xml",".yaml",".yml"];
 if(textExt.includes(ext)){if(st.size>MAX_READ_BYTES)throw new Error("Текстовый файл больше 1 МБ.");return {path:target,content:(await fs.promises.readFile(target,"utf8")).slice(0,45000),message:"Текстовый файл прочитан."};}
 if(![".docx",".doc",".rtf",".pdf",".xlsx",".xls",".pptx",".ppt"].includes(ext))throw new Error("Формат пока не поддерживается для извлечения текста.");if(st.size>20*1024*1024)throw new Error("Файл больше 20 МБ.");return await runPowerShellTask(READ_OFFICE_SCRIPT,{path:target});
}
async function createOrEditDocument(inputPath,title,content){
 if(typeof content!=="string"||!content.trim()||content.length>100000)throw new Error("Текст документа должен содержать от 1 до 100000 символов.");const info=await prepareWorkingOutput(inputPath,[".docx",".txt",".md"]);
 if(info.ext===".docx")await runPowerShellTask(CREATE_WORD_SCRIPT,{path:info.target,title:String(title||"").slice(0,300),content});
 else{const body=(title?String(title)+"\n\n":"")+content,temp=info.target+"."+crypto.randomUUID()+".tmp";await fs.promises.writeFile(temp,body,{encoding:"utf8",flag:"wx"});await fs.promises.rename(temp,info.target);}
 return {success:true,path:info.target,backupPath:info.backupPath,message:(info.backupPath?"Документ обновлён; резервная копия: "+info.backupPath:"Документ создан: "+info.target)};
}
async function createPresentation(inputPath,title,slides){
 if(!Array.isArray(slides)||slides.length<1||slides.length>30)throw new Error("Презентация должна содержать от 1 до 30 слайдов.");const normalized=slides.map((x,i)=>({title:String(x.title||("Слайд "+(i+1))).slice(0,200),body:String(x.body||"").slice(0,3500)}));if(normalized.reduce((n,x)=>n+x.title.length+x.body.length,0)>50000)throw new Error("Слишком большой объём текста презентации.");
 const info=await prepareWorkingOutput(inputPath,[".pptx"]),result=await runPowerShellTask(CREATE_PPT_SCRIPT,{path:info.target,title:String(title||"Презентация").slice(0,250),slides:normalized});return {...result,backupPath:info.backupPath,message:"Презентация PowerPoint создана: "+info.target+(info.backupPath?"; резервная копия: "+info.backupPath:"")};
}
async function uploadBrowserFile(site,inputPath,selector){
 const target=await activeSiteTarget(site||"current"),file=safePath(inputPath);if(!isInsideSearchRoots(file))throw new Error("Прикреплять можно только файлы из рабочих папок Cosmos.");const st=await fs.promises.lstat(file);if(st.isSymbolicLink()||!st.isFile())throw new Error("Выбранный путь не является обычным файлом.");if(st.size>25*1024*1024)throw new Error("Файл больше 25 МБ.");
 const css=String(selector||"input[type=file]").trim();if(!css||css.length>300)throw new Error("Некорректный CSS-селектор поля файла.");const doc=await edgeCommand(target,"DOM.getDocument",{depth:-1,pierce:true}),found=await edgeCommand(target,"DOM.querySelectorAll",{nodeId:doc.root.nodeId,selector:css});if(!found.nodeIds||found.nodeIds.length!==1)throw new Error(found.nodeIds&&found.nodeIds.length?"На странице несколько полей загрузки; укажи selector конкретного поля.":"Поле загрузки файла не найдено.");await edgeCommand(target,"DOM.setFileInputFiles",{nodeId:found.nodeIds[0],files:[file]});return {success:true,path:file,message:"Файл прикреплён к полю загрузки. Форма не отправлялась."};
}
async function sendTelegramMessage(recipient,message,confirmed){
 const who=String(recipient||"").trim(),body=String(message||"");if(!who||who.length>160||!body.trim()||body.length>12000)throw new Error("Укажи получателя и текст сообщения (до 12000 символов).");if(confirmed!==true)throw new Error("Сообщение не отправлено. Сначала покажи пользователю получателя и полный текст и запроси подтверждение.");
 const target=await activeSiteTarget("telegram"),action=function(recipient,text){const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase(),header=[...document.querySelectorAll("header,[class*='chat-info'],[class*='ChatInfo']")].map(x=>x.innerText||"").join(" "),title=document.title||"";if(!norm(header+" "+title).includes(norm(recipient)))return {ok:false,error:"Имя получателя не совпадает с заголовком открытого чата. Ничего не отправлено."};const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};const fields=[...document.querySelectorAll(".input-message-input,[contenteditable='true'],textarea")].filter(visible).filter(el=>!/(search|поиск)/i.test((el.getAttribute("placeholder")||"")+" "+(el.getAttribute("aria-label")||"")+" "+(el.className||"")));if(fields.length!==1)return {ok:false,error:"Не удалось однозначно определить поле сообщения. Ничего не отправлено."};const field=fields[0];field.focus();if(field.isContentEditable){field.textContent=text;field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}else{const proto=field.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(setter)setter.call(field,text);else field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));}const buttons=[...document.querySelectorAll("button,[role='button']")].filter(visible),send=buttons.filter(el=>[el.getAttribute("aria-label"),el.getAttribute("title"),el.innerText].some(v=>/^(send|отправить)$/i.test(String(v||"").trim())));if(send.length!==1)return {ok:false,error:"Текст подготовлен в поле, но кнопка отправки не найдена однозначно. Сообщение не отправлено."};send[0].click();return {ok:true,message:"Сообщение отправлено в чат: "+recipient};};
 const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(who)+","+JSON.stringify(body)+")");if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось отправить сообщение.");return result;
}
){$sel.Style='List Bullet';$sel.TypeText($Matches[1])}\n  else{$sel.Style='Normal';$sel.TypeText($line)}\n  $sel.TypeParagraph()\n }\n $doc.SaveAs2($p.path,12)\n}\nfinally{if($doc){$doc.Close($true)};if($word){$word.Quit()}}\n[Console]::WriteLine((ConvertTo-Json -InputObject @{success=$true;path=$p.path} -Compress))";
const CREATE_PPT_SCRIPT=__PPT_SCRIPT__;
async function readPcDocument(inputPath){
 const target=safePath(inputPath);if(!isInsideSearchRoots(target))throw new Error("Читать документы можно только в рабочих папках Cosmos.");const st=await fs.promises.stat(target);if(!st.isFile())throw new Error("Путь не является файлом.");const ext=path.extname(target).toLowerCase(),textExt=[".txt",".md",".csv",".json",".log",".html",".htm",".js",".ts",".css",".xml",".yaml",".yml"];
 if(textExt.includes(ext)){if(st.size>MAX_READ_BYTES)throw new Error("Текстовый файл больше 1 МБ.");return {path:target,content:(await fs.promises.readFile(target,"utf8")).slice(0,45000),message:"Текстовый файл прочитан."};}
 if(![".docx",".doc",".rtf",".pdf",".xlsx",".xls",".pptx",".ppt"].includes(ext))throw new Error("Формат пока не поддерживается для извлечения текста.");if(st.size>20*1024*1024)throw new Error("Файл больше 20 МБ.");return await runPowerShellTask(READ_OFFICE_SCRIPT,{path:target});
}
async function createOrEditDocument(inputPath,title,content){
 if(typeof content!=="string"||!content.trim()||content.length>100000)throw new Error("Текст документа должен содержать от 1 до 100000 символов.");const info=await prepareWorkingOutput(inputPath,[".docx",".txt",".md"]);
 if(info.ext===".docx")await runPowerShellTask(CREATE_WORD_SCRIPT,{path:info.target,title:String(title||"").slice(0,300),content});
 else{const body=(title?String(title)+"\n\n":"")+content,temp=info.target+"."+crypto.randomUUID()+".tmp";await fs.promises.writeFile(temp,body,{encoding:"utf8",flag:"wx"});await fs.promises.rename(temp,info.target);}
 return {success:true,path:info.target,backupPath:info.backupPath,message:(info.backupPath?"Документ обновлён; резервная копия: "+info.backupPath:"Документ создан: "+info.target)};
}
async function createPresentation(inputPath,title,slides){
 if(!Array.isArray(slides)||slides.length<1||slides.length>30)throw new Error("Презентация должна содержать от 1 до 30 слайдов.");const normalized=slides.map((x,i)=>({title:String(x.title||("Слайд "+(i+1))).slice(0,200),body:String(x.body||"").slice(0,3500)}));if(normalized.reduce((n,x)=>n+x.title.length+x.body.length,0)>50000)throw new Error("Слишком большой объём текста презентации.");
 const info=await prepareWorkingOutput(inputPath,[".pptx"]),result=await runPowerShellTask(CREATE_PPT_SCRIPT,{path:info.target,title:String(title||"Презентация").slice(0,250),slides:normalized});return {...result,backupPath:info.backupPath,message:"Презентация PowerPoint создана: "+info.target+(info.backupPath?"; резервная копия: "+info.backupPath:"")};
}
async function uploadBrowserFile(site,inputPath,selector){
 const target=await activeSiteTarget(site||"current"),file=safePath(inputPath);if(!isInsideSearchRoots(file))throw new Error("Прикреплять можно только файлы из рабочих папок Cosmos.");const st=await fs.promises.lstat(file);if(st.isSymbolicLink()||!st.isFile())throw new Error("Выбранный путь не является обычным файлом.");if(st.size>25*1024*1024)throw new Error("Файл больше 25 МБ.");
 const css=String(selector||"input[type=file]").trim();if(!css||css.length>300)throw new Error("Некорректный CSS-селектор поля файла.");const doc=await edgeCommand(target,"DOM.getDocument",{depth:-1,pierce:true}),found=await edgeCommand(target,"DOM.querySelectorAll",{nodeId:doc.root.nodeId,selector:css});if(!found.nodeIds||found.nodeIds.length!==1)throw new Error(found.nodeIds&&found.nodeIds.length?"На странице несколько полей загрузки; укажи selector конкретного поля.":"Поле загрузки файла не найдено.");await edgeCommand(target,"DOM.setFileInputFiles",{nodeId:found.nodeIds[0],files:[file]});return {success:true,path:file,message:"Файл прикреплён к полю загрузки. Форма не отправлялась."};
}
async function sendTelegramMessage(recipient,message,confirmed){
 const who=String(recipient||"").trim(),body=String(message||"");if(!who||who.length>160||!body.trim()||body.length>12000)throw new Error("Укажи получателя и текст сообщения (до 12000 символов).");if(confirmed!==true)throw new Error("Сообщение не отправлено. Сначала покажи пользователю получателя и полный текст и запроси подтверждение.");
 const target=await activeSiteTarget("telegram"),action=function(recipient,text){const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase(),header=[...document.querySelectorAll("header,[class*='chat-info'],[class*='ChatInfo']")].map(x=>x.innerText||"").join(" "),title=document.title||"";if(!norm(header+" "+title).includes(norm(recipient)))return {ok:false,error:"Имя получателя не совпадает с заголовком открытого чата. Ничего не отправлено."};const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};const fields=[...document.querySelectorAll(".input-message-input,[contenteditable='true'],textarea")].filter(visible).filter(el=>!/(search|поиск)/i.test((el.getAttribute("placeholder")||"")+" "+(el.getAttribute("aria-label")||"")+" "+(el.className||"")));if(fields.length!==1)return {ok:false,error:"Не удалось однозначно определить поле сообщения. Ничего не отправлено."};const field=fields[0];field.focus();if(field.isContentEditable){field.textContent=text;field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}else{const proto=field.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(setter)setter.call(field,text);else field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));}const buttons=[...document.querySelectorAll("button,[role='button']")].filter(visible),send=buttons.filter(el=>[el.getAttribute("aria-label"),el.getAttribute("title"),el.innerText].some(v=>/^(send|отправить)$/i.test(String(v||"").trim())));if(send.length!==1)return {ok:false,error:"Текст подготовлен в поле, но кнопка отправки не найдена однозначно. Сообщение не отправлено."};send[0].click();return {ok:true,message:"Сообщение отправлено в чат: "+recipient};};
 const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(who)+","+JSON.stringify(body)+")");if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось отправить сообщение.");return result;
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
  if (name === "search_internet") return await searchInternet(args.query);
  if (name === "read_pc_document") return await readPcDocument(args.path);
  if (name === "create_or_edit_document") return await createOrEditDocument(args.path, args.title, args.content);
  if (name === "create_presentation") return await createPresentation(args.path, args.title, args.slides);
  if (name === "upload_browser_file") return await uploadBrowserFile(args.site, args.path, args.selector);
  if (name === "send_telegram_message") return await sendTelegramMessage(args.recipient, args.text, args.confirmed === true);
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
      chrome: "chrome.exe",
      word: "winword.exe",
      excel: "excel.exe",
      powerpoint: "powerpnt.exe"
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
  if (name === "read_browser_page") return await readActiveBrowserPage(args.site || "current");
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
    if (modelConfig.provider === "gigachat") {
      payload.functions = LOCAL_FUNCTIONS;
      payload.function_call = "auto";
    } else {
      payload.tools = LOCAL_FUNCTIONS.map(fn => ({ type: "function", function: fn }));
      payload.tool_choice = "auto";
    }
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
    const modernCall = message.tool_calls?.[0] || null;
    const call = modernCall ? modernCall.function : message.function_call;
    const callName = call?.name;
    if (!callName || (!modernCall && choice?.finish_reason !== "function_call") || (modernCall && choice?.finish_reason !== "tool_calls")) {
      return { text: message.content || "", model: data.model || modelConfig.model, usage: totalUsage, provider: modelConfig.provider, actions };
    }
    let args = call.arguments || {};
    if (typeof args === "string") {
      try { args = JSON.parse(args); } catch { args = {}; }
    }
    let result;
    try {
      result = await executeLocalFunction(callName, args);
      actions.push({ name: callName, ok: true, summary: result.message || callName });
    } catch (error) {
      result = { error: error.message || "Инструмент завершился с ошибкой." };
      actions.push({ name: callName, ok: false, summary: result.error });
    }
    if (modernCall) {
      transcript.push({ ...message });
      transcript.push({ role: "tool", tool_call_id: modernCall.id, content: JSON.stringify(result) });
    } else {
      transcript.push({ role: "assistant", content: message.content || "", function_call: call,
        ...(message.functions_state_id ? { functions_state_id: message.functions_state_id } : {}) });
      transcript.push({ role: "function", name: callName, content: JSON.stringify(result) });
    }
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
      return send(res, 200, { ok: true, name: "Cosmos PC Bridge", version: "0.7.0",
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
  console.log("Файлы и Office: чтение документов, создание DOCX/PPTX и резервное копирование.");
  console.log("Edge Cosmos: публичные сайты, поиск в интернете, клики, формы, Telegram, VK media и загрузка файлов.");
  console.log("Остановка: Ctrl+C.");
  console.log("");
});
