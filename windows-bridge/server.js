"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");
const dns = require("node:dns").promises;
const https = require("node:https");
const githubMonitor = require("./github-monitor");
const visionRuntime = require("./vision-runtime");
const browserUia = require("./browser-uia");

function sourceFingerprint(filePath) {
  try {
    const bytes = fs.readFileSync(filePath);
    return { path: filePath, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
  } catch {
    return { path: filePath, sha256: null };
  }
}

const BRIDGE_RUNTIME_INFO = Object.freeze({
  pid: process.pid,
  parentPid: process.ppid,
  node: process.version,
  sessionName: process.env.SESSIONNAME || null,
  startedAt: new Date().toISOString(),
  entrypoint: __filename,
  workingDirectory: process.cwd(),
  sourceFiles: {
    server: sourceFingerprint(__filename),
    browserUia: sourceFingerprint(path.join(__dirname, "browser-uia.js")),
    browserUiaPowerShell: sourceFingerprint(path.join(__dirname, "browser-uia.ps1"))
  }
});

const HOST = "127.0.0.1";
const PORT = Number(process.env.COSMOS_BRIDGE_PORT || 47821);
const DATA_DIR = path.join(os.homedir(), ".cosmos-pc-bridge");
const EDGE_USER_DATA_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Microsoft", "Edge", "User Data");
const EDGE_PROFILE_DIRECTORY = "Default";
const EDGE_DEVTOOLS_ACTIVE_PORT = path.join(EDGE_USER_DATA_DIR, "DevToolsActivePort");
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
const MAX_TOOL_ROUNDS = 20;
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
const browserSnapshots = new Map();
const pendingConfirmations = new Map();
const CONFIRMATION_TTL_MS = 3 * 60 * 1000;
const CONFIRMATION_LABELS = {
  click_browser_ref: "нажать элемент страницы",
  click_browser_element: "нажать элемент страницы",
  click_desktop_control: "нажать элемент окна Windows",
  press_browser_key: "отправить клавишу Enter",
  send_telegram_message: "отправить сообщение в Telegram",
  upload_browser_file: "прикрепить файл к сайту",
  set_browser_control: "изменить настройку на сайте"
};
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function confirmationFingerprint(name, args) {
  return crypto.createHash("sha256").update(String(name) + "\0" + stableJson(args)).digest("hex");
}
function prunePendingConfirmations() {
  const now = Date.now();
  for (const [id, item] of pendingConfirmations) if (item.expiresAt <= now) pendingConfirmations.delete(id);
}
function registerPendingConfirmation(name, args, reason) {
  prunePendingConfirmations();
  if (pendingConfirmations.size >= 100) throw new Error("Слишком много ожидающих подтверждений. Повтори действие позже.");
  const storedArgs = JSON.parse(JSON.stringify(args || {}));
  const id = crypto.randomBytes(32).toString("hex");
  const fingerprint = confirmationFingerprint(name, storedArgs);
  const expiresAt = Date.now() + CONFIRMATION_TTL_MS;
  pendingConfirmations.set(id, { name, args: storedArgs, fingerprint, expiresAt });
  return {
    ok: true, confirmationRequired: true, status: "confirmation_required",
    confirmationId: id, toolName: name,
    label: CONFIRMATION_LABELS[name] || "выполнить действие",
    args: storedArgs, reason: reason || "Требуется явное подтверждение пользователя.",
    expiresAt: new Date(expiresAt).toISOString()
  };
}
function getPendingConfirmation(id) {
  prunePendingConfirmations();
  const key = String(id || ""), item = pendingConfirmations.get(key);
  if (!item) return null;
  if (item.fingerprint !== confirmationFingerprint(item.name, item.args)) {
    pendingConfirmations.delete(key);
    throw new Error("Отпечаток ожидающей операции не совпадает. Действие заблокировано.");
  }
  return item;
}
function takePendingConfirmation(id) {
  const key = String(id || ""), item = getPendingConfirmation(key);
  if (!item) return null;
  pendingConfirmations.delete(key);
  return item;
}
function requireConfirmationError(message) {
  const error = new Error(message || "Требуется подтверждение пользователя.");
  error.code = "CONFIRMATION_REQUIRED";
  return error;
}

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

function canonicalPathForContainment(target) {
  let candidate = path.resolve(target);
  const suffix = [];
  while (true) {
    try {
      return path.resolve(fs.realpathSync.native(candidate), ...suffix);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") return null;
      const parent = path.dirname(candidate);
      if (parent === candidate) return null;
      suffix.unshift(path.basename(candidate));
      candidate = parent;
    }
  }
}

function isInsideSearchRoots(target) {
  const resolved = canonicalPathForContainment(target);
  if (!resolved) return false;
  return searchRoots().some(root => {
    const canonicalRoot = canonicalPathForContainment(root);
    if (!canonicalRoot) return false;
    const relative = path.relative(canonicalRoot, resolved);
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



const LIVE_VISION_DISABLED_TOOLS = new Set([
  "open_website", "open_browser_url", "click_browser_ref", "type_browser_ref",
  "press_browser_key", "scroll_browser_page", "wait_browser_page",
  "click_browser_element", "type_browser_text", "set_browser_control",
  "get_browser_snapshot", "get_browser_state", "browser_snapshot", "control_browser_media", "upload_browser_file", "send_telegram_message"
]);

const LOCAL_FUNCTIONS = [
  { name: "search_pc_files", description: "Найти файлы на локальных дисках Windows по части имени. Только поиск, без изменения файлов.", parameters: { type: "object", properties: { query: { type: "string", description: "Часть имени файла, например резюме или договор" } }, required: ["query"] } },
  { name: "search_pc_folders", description: "Найти папки на локальных дисках Windows по точному имени.", parameters: { type: "object", properties: { name: { type: "string", description: "Имя папки, например 1" } }, required: ["name"] } },
  { name: "list_directory", description: "Показать содержимое указанной папки. Только чтение.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к папке Windows" } }, required: ["path"] } },
  { name: "read_text_file", description: "Прочитать текстовый файл размером до 1 МБ из рабочих папок Cosmos. Только чтение.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к текстовому файлу" } }, required: ["path"] } },
  { name: "get_bridge_log", description: "Прочитать последние строки журналов Windows Bridge из launcher-logs. Только чтение: максимум 200 строк на поток, максимум 1 МБ на файл; секреты и токены маскируются. Используй для диагностики Bridge, не читай эти журналы через произвольный read_text_file.", parameters: { type: "object", properties: { lines: { type: "integer", minimum: 10, maximum: 200 }, stream: { type: "string", enum: ["out", "err", "both"] } } } },
  { name: "write_project_file", description: "Создать или изменить текстовый файл внутри существующего Git-проекта в рабочих папках Cosmos. Перед перезаписью создаёт резервную копию. Разрешены только JS/JSON/HTML/CSS/Markdown/TXT/BAT/PS1/YAML.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "open_file", description: "Открыть найденный документ в приложении Windows по умолчанию. Только файлы из рабочих папок Cosmos.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к файлу из результатов поиска" } }, required: ["path"] } },
  { name: "open_folder", description: "Открыть найденную папку в Проводнике Windows. Только папки из рабочих папок Cosmos.", parameters: { type: "object", properties: { path: { type: "string", description: "Полный путь к найденной папке" } }, required: ["path"] } },
  { name: "open_application", description: "Открыть разрешённую программу Windows: Блокнот, Калькулятор, Проводник, Edge или Chrome. Не запускает произвольные команды.", parameters: { type: "object", properties: { app: { type: "string", enum: ["notepad", "calculator", "explorer", "edge", "chrome", "word", "excel", "powerpoint"], description: "Идентификатор приложения" }, path: { type: "string", description: "Необязательный путь для открытия в Проводнике" } }, required: ["app"] } },
  { name: "get_browser_snapshot", description: "Создать свежий каталог интерактивных элементов страницы. Возвращает snapshotId и одноразовые ref, а также value, placeholder, checked, disabled и координаты. После изменения DOM создай новый снапшот.", parameters: { type: "object", properties: { site: { type: "string" } }, required: ["site"] } },
  { name: "click_browser_ref", description: "Нажать элемент по одноразовому ref из свежего снапшота. Изменяющие состояние действия возвращают confirmationId; затем вызови confirm_bridge_action. Bridge выполнит сохранённую операцию только после одобрения пользователя.", parameters: { type: "object", properties: { site: { type: "string" }, snapshotId: { type: "string" }, ref: { type: "string" } }, required: ["site", "snapshotId", "ref"] } },
  { name: "type_browser_ref", description: "Ввести текст в поле по одноразовому ref из свежего снапшота и проверить значение чтением обратно.", parameters: { type: "object", properties: { site: { type: "string" }, snapshotId: { type: "string" }, ref: { type: "string" }, text: { type: "string" } }, required: ["site", "snapshotId", "ref", "text"] } },
  { name: "press_browser_key", description: "Отправить клавишу в активный элемент страницы через DevTools. Enter в форме или редакторе может потребовать confirmationId; разрешены Enter, Tab, Escape, стрелки, Space и Ctrl+A.", parameters: { type: "object", properties: { site: { type: "string" }, key: { type: "string" } }, required: ["site", "key"] } },
  { name: "read_browser_page", description: "Прочитать заголовок, адрес, видимый текст и ссылки активной вкладки Edge. Работает на любом открытом публичном сайте.", parameters: { type: "object", properties: { site: { type: "string", description: "current или любой публичный домен" } }, required: ["site"] } },
  { name: "scroll_browser_page", description: "Прокрутить любую открытую страницу вверх или вниз для загрузки дополнительного динамического содержимого.", parameters: { type: "object", properties: { site: { type: "string", description: "current или любой публичный домен" }, direction: { type: "string", enum: ["up", "down"] }, pixels: { type: "integer", minimum: 100, maximum: 1800 } }, required: ["site", "direction"] } },
  { name: "wait_browser_page", description: "Подождать загрузку динамического содержимого страницы и затем повторно прочитать её.", parameters: { type: "object", properties: { site: { type: "string", description: "current или любой публичный домен" }, seconds: { type: "integer", minimum: 1, maximum: 10 } }, required: ["site"] } },
  { name: "click_browser_element", description: "Нажать один видимый элемент по точной подписи, aria-label или title. Неизвестные/изменяющие состояние действия требуют confirmationId и отдельного одобрения через confirm_bridge_action.", parameters: { type: "object", properties: { site: { type: "string", description: "current или любой публичный домен" }, text: { type: "string" } }, required: ["site", "text"] } },
  { name: "type_browser_text", description: "Ввести текст в видимое текстовое поле с каскадным поиском по label, placeholder, aria-label, name, id и title; после ввода прочитать значение обратно и проверить совпадение. Не поддерживает поля паролей и не отправляет форму.", parameters: { type: "object", properties: { site: { type: "string", description: "current или любой публичный домен" }, field: { type: "string" }, text: { type: "string" } }, required: ["site", "field", "text"] } },
  { name: "set_browser_control", description: "Выбрать значение в выпадающем списке или установить checkbox/radio по подписи. Форму не отправляет.", parameters: { type: "object", properties: { site: { type: "string" }, field: { type: "string" }, value: { type: "string" } }, required: ["site", "field", "value"] } },
  { name: "control_browser_media", description: "Управлять воспроизведением видимого audio/video на любом открытом сайте: play, pause или toggle.", parameters: { type: "object", properties: { site: { type: "string", description: "current или любой публичный домен" }, action: { type: "string", enum: ["play", "pause", "toggle"] } }, required: ["site", "action"] } },
  { name: "search_internet", description: "Искать информацию в интернете. Возвращать заголовок, прямую ссылку и доступный текстовый сниппет. Сначала анализируй сниппеты; открывай страницу в Edge только если данных недостаточно, нужно проверить первоисточник или выполнить действие на сайте.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "fetch_web_page", description: "Получить и извлечь основной текст публичной веб-страницы по HTTP/HTTPS. Используй после поиска, если сниппета недостаточно для проверки фактов. Не выполняет JavaScript и не заменяет Edge для интерактивных действий. Запрещены локальные/частные IP и небезопасные перенаправления.", parameters: { type: "object", properties: { url: { type: "string", description: "Публичный HTTP/HTTPS URL из результатов поиска или предоставленный пользователем" } }, required: ["url"] } },
  { name: "send_telegram_message", description: "Создать запрос на отправку сообщения в открытый чат Telegram. Bridge сохранит операцию и вернёт confirmationId; фактическая отправка возможна только через confirm_bridge_action после одобрения пользователя. Сверяет имя получателя с заголовком чата.", parameters: { type: "object", properties: { recipient: { type: "string" }, text: { type: "string" } }, required: ["recipient", "text"] } },
  { name: "upload_browser_file", description: "Запросить прикрепление файла из рабочих папок Cosmos к полю загрузки на открытом сайте. Требует отдельного подтверждения пользователя; форму не отправляет.", parameters: { type: "object", properties: { site: { type: "string" }, path: { type: "string" }, selector: { type: "string" } }, required: ["site", "path"] } },
  { name: "read_pc_document", description: "Прочитать текстовый документ или извлечь текст из DOCX/DOC, PDF, XLSX/XLS и PPTX/PPT на компьютере.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "create_or_edit_document", description: "Создать или полностью обновить TXT, MD или DOCX документ в рабочей папке. Для существующего файла создаёт резервную копию.", parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "create_spreadsheet", description: "Создать XLSX-книгу с листом, заголовками и строками данных. Проверить файл после создания. Для существующего файла создаёт резервную копию.", parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, sheetName: { type: "string" }, headers: { type: "array", items: { type: "string" } }, rows: { type: "array", items: { type: "array", items: { type: "string" } } } }, required: ["path", "headers", "rows"] } },
  { name: "create_presentation", description: "Создать презентацию PPTX из заголовка и набора слайдов в рабочей папке. Для существующего файла создаёт резервную копию. Требуется установленный Microsoft PowerPoint.", parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, slides: { type: "array", items: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] } } }, required: ["path", "title", "slides"] } },
  { name: "open_browser_url", description: "Открыть пользовательскую HTTP/HTTPS ссылку на публичный сайт в текущей вкладке Edge Cosmos. Новые вкладки не создаёт.", parameters: { type: "object", properties: { url: { type: "string", description: "Полная публичная ссылка" } }, required: ["url"] } },
  { name: "open_website", description: "Открыть публичный HTTP/HTTPS URL в обычном профиле Microsoft Edge (Default) без DevTools/CDP и без Remote Debugging. Используй для открытия сайтов и ссылок; локальные и служебные адреса запрещены.", parameters: { type: "object", properties: { url: { type: "string", description: "Полный публичный HTTP/HTTPS адрес сайта" } }, required: ["url"] } },
  { name: "open_default_browser_url", description: "Резервный совместимый псевдоним open_website. Для обычного открытия публичного URL в Microsoft Edge Default предпочитай open_website. Без DevTools/CDP и без создания отдельного профиля.", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  { name: "desktop_action", description: "Визуальное управление рабочим столом Windows. СТРОГО РАЗЛИЧАЙ: action=move — только переместить указатель мыши, без нажатия; если пользователь просит «перемести курсор», «наведи», «подведи мышь» или «покажи на кнопке», используй move, НИКОГДА click. action=click — нажать левую кнопку мыши. Перед координатным действием вызови inspect_desktop_screen и используй x/y из свежего кадра; Bridge масштабирует их к исходному экрану. Поддерживаются move, click, click_right, scroll, press_key, type_text. Для click сначала используется Windows UI Automation по элементу под координатами, затем резервный SendInput, если UIA не может нажать элемент. Клики и Enter требуют подтверждения. type_text разрешён только после проверки фокуса поля. Инструмент сообщает только об отправке действия и не подтверждает изменение интерфейса. После любого действия получи новый кадр и проверь результат; не повторяй автоматически. Отправка форм и сообщений запрещена.", parameters: { type: "object", properties: { action: { type: "string", enum: ["move", "click", "click_right", "scroll", "press_key", "type_text"] }, x: { type: "integer" }, y: { type: "integer" }, direction: { type: "string", enum: ["up", "down"] }, amount: { type: "integer", minimum: 1, maximum: 10 }, key: { type: "string" }, text: { type: "string" } }, required: ["action"] } },
  { name: "get_desktop_windows", description: "Посмотреть видимые окна Windows через системный UI Automation. Возвращает заголовок, процесс, PID, HWND и признак активного окна. Не использует CDP и не меняет состояние окон.", parameters: { type: "object", properties: {} } },
  { name: "get_desktop_controls", description: "Для ЛЮБОГО обычного приложения Windows, включая Блокнот, Проводник и окна диалогов (не для DOM/страницы сайта). Сначала вызови get_desktop_windows, выбери точный заголовок и PID целевого окна, затем передай windowTitle в get_desktop_controls. Не вызывай get_browser_controls для окон не-Edge.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, query: { type: "string" }, controlTypes: { type: "array", items: { type: "string" } }, includeOffscreen: { type: "boolean" }, includeDisabled: { type: "boolean" }, maxNodes: { type: "integer", minimum: 100, maximum: 10000 }, maxResults: { type: "integer", minimum: 1, maximum: 1000 } } } },
  { name: "click_desktop_control", description: "Нажать найденный элемент Windows по runtimeId из свежего get_desktop_controls. Перед действием проверяются foreground HWND/PID и принадлежность элемента целевому процессу. После нажатия требуется новый снимок; внешние или необратимые действия требуют подтверждения.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, text: { type: "string" }, runtimeId: { type: "string" }, controlType: { type: "string" } } } },
  { name: "type_desktop_control", description: "Ввести Unicode-текст в элемент Edit или Document выбранного окна Windows по runtimeId из свежего get_desktop_controls. Проверяются foreground HWND/PID, фокус, доступность записи и точное значение после повторного чтения UI Automation. Парольные поля запрещены.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, field: { type: "string" }, runtimeId: { type: "string" }, text: { type: "string" } }, required: ["text"] } },
  { name: "press_desktop_key", description: "Отправить разрешённую клавишу в foreground-окно Windows через UI Automation input. Перед действием проверяется целевое окно; Enter для отправки формы требует подтверждения. После нажатия результат нужно проверить новым снимком.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, key: { type: "string" }, purpose: { type: "string", enum: ["search", "submit", "navigation"] } }, required: ["key"] } },
  { name: "scroll_desktop_control", description: "Прокрутить выбранное окно Windows через UI Automation ScrollPattern с безопасным PageUp/PageDown fallback. После действия получи новый снимок элементов.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, direction: { type: "string", enum: ["up", "down"] } }, required: ["direction"] } },
  { name: "get_browser_tabs", description: "Получить список открытых вкладок Microsoft Edge через Windows UI Automation, без CDP и без переключения вкладок. Для каждого окна возвращает processId и windowHwnd: сохраняй эту пару и используй её для следующих switch_browser_tab/get_browser_controls. Заголовок окна — только резервный способ адресации.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, processId: { type: "integer" }, windowHwnd: { type: "string" } } } },
  { name: "switch_browser_tab", description: "Переключиться на открытую вкладку Edge по tabIndex из get_browser_tabs. Всегда передавай processId и windowHwnd той же строки get_browser_tabs; это стабильнее заголовка окна, который меняется после переключения вкладки. tabTitle/windowTitle — только резервный вариант. Использует UI Automation, не CDP.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, processId: { type: "integer" }, windowHwnd: { type: "string" }, windowIndex: { type: "integer", minimum: 0 }, tabTitle: { type: "string" }, tabIndex: { type: "integer", minimum: 0 } } } },
  { name: "get_browser_controls", description: "ТОЛЬКО для интерфейса страницы в окне Microsoft Edge. Не используй для Блокнота, Проводника или других приложений Windows. Для произвольных окон используй get_desktop_windows/get_desktop_controls. Для стабильной адресации передавай processId и windowHwnd из get_browser_tabs; не полагайся на windowTitle после переключения вкладки. UIA возвращает кнопки, ссылки, поля, вкладки, флажки и списки; стандартный таймаут снимка 30 секунд, исходная причина ошибки возвращается отдельным code.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, processId: { type: "integer" }, windowHwnd: { type: "string" }, windowIndex: { type: "integer", minimum: 0 }, timeoutMs: { type: "integer", minimum: 5000, maximum: 30000 }, query: { type: "string" }, controlTypes: { type: "array", items: { type: "string" } }, includeOffscreen: { type: "boolean" }, includeDisabled: { type: "boolean" }, maxNodes: { type: "integer", minimum: 100, maximum: 10000 }, maxResults: { type: "integer", minimum: 1, maximum: 1000 } } } },
  { name: "click_browser_control", description: "Найти элемент Edge и отправить UIA Invoke. Сам факт Invoke не считается подтверждением изменения страницы: после вызова обязательно получи новый снимок UI Automation и проверь фактический результат. Внешние действия по-прежнему требуют подтверждения.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, text: { type: "string" }, runtimeId: { type: "string" }, controlType: { type: "string" } } } },
  { name: "type_browser_control", description: "Найти поле ввода Edge, проверить foreground HWND/PID и фокус, отправить текст реальными Unicode SendInput событиями и сверить значение повторным чтением UIA. Это подтверждает ввод в поле, но не отправку формы или выполнение поиска.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, field: { type: "string" }, runtimeId: { type: "string" }, text: { type: "string" } }, required: ["text"] } },
  { name: "press_browser_key_uia", description: "Передать клавишу только если целевое окно Edge действительно foreground. Отправка клавиши сама по себе не подтверждает изменение страницы: после неё получи свежий снимок UIA и сравни состояние. Enter вне распознанного поискового поля требует подтверждения.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, key: { type: "string" }, purpose: { type: "string", enum: ["search", "submit", "other"] } }, required: ["key"] } },
  { name: "scroll_browser_control", description: "Отправить команду прокрутки только в проверенное foreground-окно Edge. Сам факт вызова ScrollPattern/PageDown не подтверждает изменение видимой области; после действия проверь свежий снимок UIA.", parameters: { type: "object", properties: { windowTitle: { type: "string" }, direction: { type: "string", enum: ["up", "down"] }, pixels: { type: "integer", minimum: 100, maximum: 1800 } }, required: ["direction"] } },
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
function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const p = address.split(".").map(Number), a = p[0], b = p[1], c = p[2];
    if (a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 0 || b === 168)) ||
        (a === 192 && b === 88 && c === 99) ||
        (a === 198 && (b === 18 || b === 19 || b === 51)) ||
        (a === 203 && b === 0 && c === 113)) return false;
    return true;
  }
  if (family === 6) {
    const ip = address.toLowerCase();
    if (!/^[23][0-9a-f]{3}:/.test(ip)) return false;
    if (ip.startsWith("2001:db8:") || ip.startsWith("2001:0:") || ip.startsWith("2002:")) return false;
    return true;
  }
  return false;
}

async function requestPublicPage(input, redirects = 0) {
  const parsed = validatePublicUrl(input);
  if (redirects > 5) throw new Error("Слишком много перенаправлений (больше пяти).");
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const addresses = await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicIp(item.address))) {
    throw new Error("Домен разрешается в локальный, служебный или зарезервированный IP; запрос заблокирован.");
  }
  const selected = addresses[0];
  const transport = parsed.protocol === "https:" ? https : http;

  return await new Promise((resolve, reject) => {
    const request = transport.request(parsed, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; CosmosAssistant/0.7.6)",
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9",
        "Accept-Encoding": "identity"
      },
      lookup: (_hostname, options, callback) => options?.all ? callback(null, [{ address: selected.address, family: selected.family }]) : callback(null, selected.address, selected.family),
      timeout: 15000
    }, response => {
      const status = Number(response.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        response.resume();
        if (!location) return reject(new Error("Сервер вернул перенаправление без адреса."));
        let next;
        try { next = new URL(location, parsed).href; }
        catch { return reject(new Error("Некорректный адрес перенаправления.")); }
        requestPublicPage(next, redirects + 1).then(resolve, reject);
        return;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        return reject(new Error("Страница вернула HTTP " + status + "."));
      }
      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      if (!/(text\/html|application\/xhtml\+xml|text\/plain)/i.test(contentType)) {
        response.resume();
        return reject(new Error("Неподдерживаемый тип содержимого: " + (contentType || "не указан") + "."));
      }
      const declared = Number(response.headers["content-length"] || 0);
      if (declared > 1024 * 1024) {
        response.destroy();
        return reject(new Error("Страница превышает ограничение 1 МБ."));
      }
      const chunks = [];
      let bytes = 0;
      response.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) {
          response.destroy(new Error("Страница превысила ограничение 1 МБ."));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({
        url: parsed.href,
        status,
        contentType,
        body: Buffer.concat(chunks).toString("utf8")
      }));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Истекло время ожидания загрузки страницы (15 секунд).")));
    request.on("error", reject);
    request.end();
  });
}

async function fetchWebPage(input) {
  const fetched = await requestPublicPage(input);
  const titleMatch = fetched.body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripSearchMarkup(titleMatch[1]).slice(0, 300) : "";
  const visible = fetched.body
    .replace(/<(script|style|noscript|svg|nav|header|footer|form|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const text = stripSearchMarkup(visible).slice(0, 15000);
  if (!text.trim()) throw new Error("Не удалось извлечь текст. Возможно, страница формируется JavaScript или требует авторизации.");
  return {
    url: fetched.url,
    status: fetched.status,
    contentType: fetched.contentType,
    title,
    text,
    truncated: text.length >= 15000,
    message: "Текст публичной страницы извлечён без запуска JavaScript."
  };
}

function normalizeAllowedUrl(input){return validatePublicUrl(input).href;}
async function assertPublicBrowserUrl(input) {
  const parsed = validatePublicUrl(input);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicIp(item.address))) {
    throw new Error("Переход заблокирован: домен ведёт на локальный, служебный или зарезервированный IP.");
  }
  return parsed.href;
}

async function waitForBrowserNavigation(targetId, expectedUrl, previousUrl = null, timeoutMs = 15000) {
  const expected = new URL(expectedUrl);
  const expectedHost = expected.hostname.toLowerCase().replace(/^www\./, "");
  const deadline = Date.now() + timeoutMs;
  let lastUrl = null;
  let lastError = null;
  while (Date.now() < deadline) {
    let target = null;
    try {
      target = (await edgeTargets()).find(item => item.id === targetId) || null;
    } catch (error) {
      lastError = error;
    }
    if (target) {
      lastUrl = target.url || null;
      try {
        const state = await edgeEvaluate(target, "({url:location.href,title:document.title,readyState:document.readyState})");
        const actual = new URL(state && state.url || target.url);
        const actualHost = actual.hostname.toLowerCase().replace(/^www\./, "");
        const sameHost = actualHost === expectedHost || actualHost.endsWith("." + expectedHost);
        if (sameHost && ["interactive", "complete"].includes(state.readyState) && (actual.href === expected.href || actual.href !== String(previousUrl || ""))) {
          activeBrowserTargetId = targetId;
          return { id: targetId, url: actual.href, title: String(state.title || ""), readyState: state.readyState };
        }
        lastUrl = actual.href;
      } catch (error) {
        lastError = error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const error = new Error("Edge не подтвердил переход за " + timeoutMs + " мс. Последний адрес: " + String(lastUrl || "не получен") + (lastError ? ". " + String(lastError.message || lastError).slice(0, 240) : ""));
  error.code = "EDGE_NAVIGATION_TIMEOUT";
  error.details = { targetId, expectedUrl, lastUrl, timeoutMs };
  throw error;
}

async function waitForNewBrowserTarget(expectedUrl, timeoutMs = 20000) {
  const expected = new URL(expectedUrl);
  const expectedHost = expected.hostname.toLowerCase().replace(/^www\./, "");
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const tabs = await edgeTargets();
      const target = tabs.find(item => {
        try {
          const host = new URL(item.url).hostname.toLowerCase().replace(/^www\./, "");
          return host === expectedHost || host.endsWith("." + expectedHost);
        } catch { return false; }
      });
      if (target) return await waitForBrowserNavigation(target.id, expectedUrl, "about:blank", Math.max(1000, deadline - Date.now()));
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const error = new Error("Edge не предоставил вкладку для " + expectedHost + " за " + timeoutMs + " мс." + (lastError ? " " + String(lastError.message || lastError).slice(0, 240) : ""));
  error.code = "EDGE_TARGET_UNAVAILABLE";
  error.details = { expectedUrl, timeoutMs };
  throw error;
}

function normalizeEdgeProfilePath(value) {
  return path.win32.normalize(String(value || "")).replace(/[\\/]+/g, "\\").replace(/\\+$/, "").toLowerCase();
}

function getRunningEdgeProcesses() {
  if (process.platform !== "win32") return [];
  const script = "$ErrorActionPreference='Stop'; $items=Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' } | Select-Object ProcessId,CommandLine; if($null -eq $items){'[]'}else{@($items) | ConvertTo-Json -Compress}";
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(String(result.stderr || "Не удалось проверить запущенные процессы Edge.").trim().slice(0, 500));
    error.code = "EDGE_PROCESS_CHECK_FAILED";
    throw error;
  }
  const output = String(result.stdout || "").trim();
  if (!output) return [];
  let parsed;
  try { parsed = JSON.parse(output); }
  catch {
    const error = new Error("Не удалось разобрать список процессов Edge; запуск отменён.");
    error.code = "EDGE_PROCESS_CHECK_FAILED";
    throw error;
  }
  return Array.isArray(parsed) ? parsed : [parsed];
}

function findEdgeProcessesUsingDefaultProfile(processes) {
  const requested = normalizeEdgeProfilePath(EDGE_USER_DATA_DIR);
  return (Array.isArray(processes) ? processes : []).filter(item => {
    const commandLine = String(item && (item.CommandLine || item.commandLine) || "");
    if (!commandLine || /(?:^|\s)--type=/i.test(commandLine)) return false;
    const normalized = commandLine.replaceAll('"', "").replaceAll("'", "").replace(/[\\/]+/g, "\\").toLowerCase();
    return normalized.includes("--user-data-dir=" + requested) ||
      (!/--user-data-dir(?:=|\s)/i.test(commandLine) && commandLine.toLowerCase().includes("msedge.exe"));
  });
}

async function openBrowserSite(input) {
  if (process.platform !== "win32") throw new Error("Открытие Edge Default доступно только в Windows.");
  const targetUrl = await assertPublicBrowserUrl(input);
  const executable = findEdgeExecutable();
  if (!executable) throw new Error("Microsoft Edge не найден.");

  // Opening a public URL must not depend on DevTools/CDP or Remote Debugging.
  // Invoking Edge without profile/debugging switches uses the normal Default profile.
  await launchDetached(executable, [targetUrl]);
  return {
    success: true,
    url: targetUrl,
    profile: "обычный профиль Microsoft Edge (Default)",
    accessMode: "no-cdp",
    message: "Ссылка передана обычному Microsoft Edge. Remote Debugging не требуется."
  };
}


async function readEdgeDevToolsPort() {
  let raw;
  try { raw = await fs.promises.readFile(EDGE_DEVTOOLS_ACTIVE_PORT, "utf8"); }
  catch (cause) {
    const error = new Error("Не найден DevToolsActivePort профиля Edge Default. Для управления обычным профилем Edge должен быть запущен с удалённой отладкой. Bridge не закрывает браузер и не создаёт второй профиль.");
    error.code = "EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE";
    error.details = { filePath: EDGE_DEVTOOLS_ACTIVE_PORT, cause: String(cause && cause.message || cause).slice(0, 240) };
    throw error;
  }
  const port = Number(String(raw).trim().split(/\r?\n/)[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const error = new Error("Файл DevToolsActivePort профиля Edge Default содержит некорректный порт.");
    error.code = "EDGE_DEVTOOLS_ENDPOINT_INVALID";
    error.details = { filePath: EDGE_DEVTOOLS_ACTIVE_PORT };
    throw error;
  }
  return port;
}

async function edgeTargets() {
  const port = await readEdgeDevToolsPort();
  const response = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(3000) });
  if (!response.ok) {
    const error = new Error("CDP Edge Default недоступен на порту из DevToolsActivePort.");
    error.code = "EDGE_CDP_UNAVAILABLE";
    error.details = { port };
    throw error;
  }
  const targets = await response.json();
  return targets.filter(t => t.type === "page" && t.webSocketDebuggerUrl);
}

async function edgeEvaluate(target, expression) {
  const guardedExpression = "(async()=>{try{return {__cosmosEvalOk:true,value:await (" + expression + ")}}catch(error){return {__cosmosEvalOk:false,name:error&&error.name||\"Error\",message:error&&error.message||String(error),stack:error&&error.stack?String(error.stack).slice(0,4000):null}}})()";
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("Истекло время ожидания ответа Edge.")); }, 10000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({
      id, method: "Runtime.evaluate",
      params: { expression: guardedExpression, returnByValue: true, awaitPromise: true }
    })));
    ws.addEventListener("message", event => {
      let packet;
      try { packet = JSON.parse(String(event.data)); } catch { return; }
      if (packet.id !== id) return;
      clearTimeout(timer);
      ws.close();
      if (packet.error) return reject(new Error(packet.error.message || "Ошибка DevTools."));
      const result = packet.result?.result;
      if (result?.subtype === "error") return reject(new Error(result.description || "Ошибка выполнения скрипта Edge."));
      const envelope = result?.value;
      if (envelope && envelope.__cosmosEvalOk === false) {
        const error = new Error("INTERNAL_ERROR: " + envelope.name + ": " + envelope.message);
        error.code = "INTERNAL_ERROR";
        error.details = { name: envelope.name, message: envelope.message, stack: envelope.stack, targetId: target.id, url: target.url };
        return reject(error);
      }
      resolve(envelope && envelope.__cosmosEvalOk === true ? envelope.value : envelope);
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


async function getBrowserSnapshot(site) {
  const target=await activeSiteTarget(site||"current");
  const collect=function(){
    function normalizeText(value){return String(value||"").replace(/\\s+/g," ").trim().slice(0,180);}
    function isVisible(element){
      const style=getComputedStyle(element);
      const bounds=element.getBoundingClientRect();
      return style.display!=="none"&&style.visibility!=="hidden"&&Number(style.opacity||1)>0&&bounds.width>0&&bounds.height>0;
    }
    const selector="button,a,input,textarea,select,[role='button'],[role='link'],[role='tab'],[role='checkbox'],[role='radio'],[role='switch'],[role='menuitem'],[role='option'],[role='searchbox'],[contenteditable='true'],[tabindex]:not([tabindex='-1']),[onclick],[data-testid]";
    const nodes=Array.from(new Set(document.querySelectorAll(selector))).filter(isVisible).slice(0,250);
    function selectorPath(element){
      if(element.id)return "#"+CSS.escape(element.id);
      const parts=[];
      let current=element;
      while(current&&current.nodeType===1&&current!==document.documentElement){
        let part=current.tagName.toLowerCase();
        const parent=current.parentElement;
        if(current.id){part+="#"+CSS.escape(current.id);parts.unshift(part);break;}
        if(parent){
          const siblings=Array.from(parent.children).filter(function(child){return child.tagName===current.tagName;});
          if(siblings.length>1)part+=":nth-of-type("+(siblings.indexOf(current)+1)+")";
        }
        parts.unshift(part);
        current=parent;
      }
      return parts.join(">");
    }
    return nodes.map(function(element,index){
      const bounds=element.getBoundingClientRect();
      const labels=element.labels?Array.from(element.labels).map(function(label){return normalizeText(label.innerText);}).filter(Boolean):[];
      const inputType=(element.getAttribute("type")||"").toLowerCase();
      const textValue=element.innerText||element.textContent||element.value;
      const roleValue=element.getAttribute("role")||"";
      const nameValue=element.getAttribute("name")||"";
      const placeholderValue=element.getAttribute("placeholder")||"";
      const signatureParts=[
        element.tagName.toLowerCase(),
        normalizeText(textValue),
        roleValue,
        nameValue,
        placeholderValue,
        Math.round(bounds.x),
        Math.round(bounds.y),
        Math.round(bounds.width),
        Math.round(bounds.height)
      ];
      return {
        index:index,
        ref:"e"+(index+1),
        selector:selectorPath(element),
        tag:element.tagName.toLowerCase(),
        role:roleValue,
        text:normalizeText(textValue),
        ariaLabel:normalizeText(element.getAttribute("aria-label")),
        title:normalizeText(element.getAttribute("title")),
        placeholder:normalizeText(placeholderValue),
        name:nameValue,
        type:inputType,
        value:("value" in element)?String(element.value||"").slice(0,300):null,
        checked:("checked" in element)?!!element.checked:null,
        disabled:!!element.disabled,
        readOnly:!!element.readOnly,
        labels:labels,
        rect:{x:Math.round(bounds.x),y:Math.round(bounds.y),width:Math.round(bounds.width),height:Math.round(bounds.height)},
        inViewport:bounds.right>0&&bounds.bottom>0&&bounds.left<innerWidth&&bounds.top<innerHeight,
        signature:signatureParts.join("|")
      };
    });
  };
  const page=await edgeEvaluate(target,"("+collect.toString()+")()");
  const snapshotId=crypto.randomUUID();
  const elements=Array.isArray(page)?page:[];
  browserSnapshots.set(snapshotId,{targetId:target.id,url:target.url,createdAt:Date.now(),elements:elements});
  for(const [oldId,snapshot] of browserSnapshots){
    if(Date.now()-snapshot.createdAt>120000)browserSnapshots.delete(oldId);
  }
  return {
    snapshotId:snapshotId,
    url:target.url,
    count:elements.length,
    elements:elements.map(function(item){const copy=Object.assign({},item);delete copy.signature;return copy;}),
    message:"Создан свежий каталог интерактивных элементов. Ref действуют только для этого снапшота."
  };
}
function getSnapshotEntry(snapshotId,ref,target){
  const requestedId=String(snapshotId||""),requestedRef=String(ref||""),snap=browserSnapshots.get(requestedId);
  const base={snapshotId:requestedId||null,ref:requestedRef||null,targetId:target&&target.id||null,targetUrl:target&&target.url||null,storedSnapshotCount:browserSnapshots.size};
  if(!snap||Date.now()-snap.createdAt>120000){
    const error=new Error("SNAPSHOT_EXPIRED: снапшот отсутствует или устарел. Создай новый.");
    error.code="SNAPSHOT_EXPIRED";error.details={...base,storedSnapshotIds:Array.from(browserSnapshots.keys()).slice(-8)};throw error;
  }
  if(snap.targetId!==target.id||snap.url!==target.url){
    const error=new Error("SNAPSHOT_STALE: вкладка изменилась. Создай новый снапшот.");
    error.code="SNAPSHOT_STALE";error.details={...base,storedTargetId:snap.targetId,storedUrl:snap.url};throw error;
  }
  const item=snap.elements.find(function(x){return x.ref===requestedRef;});
  if(!item){
    const error=new Error("REF_NOT_FOUND: ref отсутствует в этом снапшоте.");
    error.code="REF_NOT_FOUND";error.details={...base,elementCount:snap.elements.length,firstRefs:snap.elements.slice(0,12).map(function(x){return x.ref;})};throw error;
  }
  return item;
}
async function clickBrowserRef(site,snapshotId,ref,confirmed){
  const target=await activeSiteTarget(site||"current"),entry=getSnapshotEntry(snapshotId,ref,target);
  const action=function(selector,signature,approved){
    const el=document.querySelector(selector);
    if(!el)return {ok:false,error:"STALE_REF: элемент больше не существует."};
    const norm=function(v){return String(v||"").replace(/\s+/g," ").trim().slice(0,180);};
    const r=el.getBoundingClientRect();
    const current=[el.tagName.toLowerCase(),norm(el.innerText||el.textContent||el.value),el.getAttribute("role")||"",el.getAttribute("name")||"",el.getAttribute("placeholder")||"",Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)].join("|");
    if(current!==signature)return {ok:false,error:"STALE_REF: сигнатура элемента изменилась. Создай новый снапшот."};
    const s=getComputedStyle(el);
    if(s.display==="none"||s.visibility==="hidden"||r.width<=0||r.height<=0||el.disabled)return {ok:false,error:"Элемент скрыт или недоступен."};
    const x=Math.max(0,Math.min(innerWidth-1,r.left+r.width/2)),y=Math.max(0,Math.min(innerHeight-1,r.top+r.height/2)),top=document.elementFromPoint(x,y);
    if(!top||!(top===el||el.contains(top)||top.contains(el)))return {ok:false,error:"CLICK_BLOCKED: точка клика перекрыта другим элементом."};
    const label=[el.innerText,el.getAttribute("aria-label"),el.title,el.value].filter(Boolean).join(" ").replace(/\s+/g," ").trim();
    const riskyLabel=/(отправ|опубликов|публикац|удал|купить|оплат|плат[её]ж|отклик|заказать|заказ|оформ|подпис|лайк|сохран|измен|обнов|добав|корзин|избран|активир|включ|выключ|присоедин|поделиться|приглас|регист|готов|заверш|принять|соглас|отказ|войти|выход|submit|send|publish|delete|remove|buy|pay|checkout|order|purchase|apply|confirm|accept|approve|reject|decline|agree|consent|login|logout|sign in|sign out|subscribe|follow|like|save|change|update|add|cart|favorite|wishlist|activate|enable|disable|join|share|invite|register|done|complete|finish|okay|ok)/i.test(label)||/^(ок|готово)$/i.test(label);
    const safeLabel=/^(назад|далее|впер[её]д|предыдущ(ая|ий)|следующ(ая|ий)|back|next|previous|close|закрыть|отмена|cancel|play|pause|поиск|search|фильтр|filter|сортир|sort|показать|show|скрыть|hide|развернуть|свернуть|expand|collapse)(?:\s|$|[.:!])/i.test(label);
    const riskyHref=/(?:add|cart|checkout|buy|purchase|payment|pay|delete|remove|unsubscribe|subscribe|follow|like|save|bookmark|share|invite|join|order|apply|submit|confirm|accept|approve|reject|decline|agree|consent|activate|disable|enable|update|change|edit|create|send|publish|upload|login|logout|register|отправ|оплат|корзин|купить|удал|заказ|оформ|подпис|отклик|сохран|измен|создат|добав|активир|включ|выключ)/i.test(el.href||"");
    const navigationLink=el.tagName==="A"&&!!el.href&&!el.closest("form")&&!riskyLabel&&!riskyHref;
    const safeReadOnly=!riskyLabel&&(safeLabel||navigationLink||el.getAttribute("role")==="tab"||el.hasAttribute("aria-expanded"));
    const submit=el.matches("button[type='submit'],input[type='submit']");
    if((submit||!safeReadOnly)&&!approved)return {ok:false,code:"CONFIRMATION_REQUIRED",confirmationRequired:true,error:"Это действие требует отдельного подтверждения пользователя."};
    el.click();return {ok:true,message:"Нажат элемент по свежему ref: "+label.slice(0,160)};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(entry.selector)+","+JSON.stringify(entry.signature)+","+(confirmed===true?"true":"false")+")");
  if(!result||!result.ok){
    const message=result&&result.error||"Не удалось выполнить клик по ref.";
    const error=new Error(message);
    error.code=result&&result.code||(/STALE_REF|CLICK_BLOCKED/.exec(message)||[])[0]||"REF_ACTION_ERROR";
    error.details={snapshotId:String(snapshotId||""),ref:String(ref||""),targetId:target.id,targetUrl:target.url,selector:entry.selector};
    throw error;
  }
  browserSnapshots.delete(snapshotId);
  return result;
}
async function typeBrowserRef(site,snapshotId,ref,value){
  const target=await activeSiteTarget(site||"current"),entry=getSnapshotEntry(snapshotId,ref,target),content=String(value==null?"":value);
  if(content.length>12000)throw new Error("Текст превышает 12000 символов.");
  const action=function(selector,signature,text){
    const el=document.querySelector(selector);if(!el)return {ok:false,error:"STALE_REF: поле исчезло."};
    const norm=function(v){return String(v||"").replace(/\s+/g," ").trim().slice(0,180);};
    const r=el.getBoundingClientRect();
    const current=[el.tagName.toLowerCase(),norm(el.innerText||el.textContent||el.value),el.getAttribute("role")||"",el.getAttribute("name")||"",el.getAttribute("placeholder")||"",Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)].join("|");
    if(current!==signature)return {ok:false,error:"STALE_REF: сигнатура поля изменилась. Создай новый снапшот."};
    if(el.disabled||el.readOnly||el.getAttribute("aria-disabled")==="true")return {ok:false,error:"Поле недоступно для ввода."};
    el.focus();
    if(el.isContentEditable){el.textContent=text;el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}
    else {const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,set=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(set)set.call(el,text);else el.value=text;el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));}
    const readBack=String(el.isContentEditable?el.textContent:el.value==null?"":el.value);
    return {ok:readBack===text,readBack,verified:readBack===text,message:readBack===text?"Текст введён и проверен чтением обратно.":"Значение после ввода не совпало."};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(entry.selector)+","+JSON.stringify(entry.signature)+","+JSON.stringify(content)+")");
  if(!result||!result.ok){
    const message=result&&result.error||"Не удалось ввести текст по ref.";
    const error=new Error(message);
    error.code=(/STALE_REF/.exec(message)||[])[0]||"REF_ACTION_ERROR";
    error.details={snapshotId:String(snapshotId||""),ref:String(ref||""),targetId:target.id,targetUrl:target.url,selector:entry.selector};
    throw error;
  }
  browserSnapshots.delete(snapshotId);
  return result;
}
async function pressBrowserKey(site,key,confirmed){
  const target=await activeSiteTarget(site||"current"),value=String(key||"").trim();
  const keys={"Enter":{key:"Enter",code:"Enter",keyCode:13},"Tab":{key:"Tab",code:"Tab",keyCode:9},"Escape":{key:"Escape",code:"Escape",keyCode:27},"ArrowUp":{key:"ArrowUp",code:"ArrowUp",keyCode:38},"ArrowDown":{key:"ArrowDown",code:"ArrowDown",keyCode:40},"ArrowLeft":{key:"ArrowLeft",code:"ArrowLeft",keyCode:37},"ArrowRight":{key:"ArrowRight",code:"ArrowRight",keyCode:39},"Space":{key:" ",code:"Space",keyCode:32},"Ctrl+A":{key:"a",code:"KeyA",keyCode:65,modifiers:2}};
  const spec=keys[value];if(!spec)throw new Error("Клавиша не разрешена. Используй Enter, Tab, Escape, стрелки, Space или Ctrl+A.");
  if(value==="Enter"&&confirmed!==true){
    const mutatingForm=await edgeEvaluate(target,"(()=>{const el=document.activeElement;if(!el)return false;const visible=x=>{const r=x.getBoundingClientRect(),s=getComputedStyle(x);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'};const form=el.form||(el.closest&&el.closest('form'));if(form&&[...form.querySelectorAll('button,input[type=button],input[type=submit],[role=button]')].some(visible))return true;if(el.matches('textarea,[contenteditable=true]')){const root=el.closest('form,[role=group],[class*=composer],[class*=message],[class*=editor]')||el.parentElement?.parentElement;if(root&&[...root.querySelectorAll('button,input[type=button],input[type=submit],[role=button]')].some(visible))return true;return [...document.querySelectorAll('button,input[type=button],input[type=submit],[role=button]')].filter(visible).length>0;}return false;})()");
    if(mutatingForm)throw requireConfirmationError("Enter заблокирован: активное поле связано с кнопками действия. Требуется отдельное подтверждение.");
  }
  await edgeCommand(target,"Input.dispatchKeyEvent",Object.assign({type:"keyDown"},spec));
  await edgeCommand(target,"Input.dispatchKeyEvent",Object.assign({type:"keyUp"},spec));
  browserSnapshots.clear();
  return {success:true,key:value,message:"Клавиша "+value+" отправлена активному элементу страницы через DevTools."};
}

async function readActiveBrowserPage(site) {
  const target=await activeSiteTarget(site||"current");
  const expression="({title:document.title,url:location.href,text:(document.body?.innerText||'').slice(0,20000),links:Array.from(document.querySelectorAll('a[href]')).map(a=>({title:(a.innerText||a.getAttribute('aria-label')||a.title||'').trim().replace(/\\\\s+/g,' ').slice(0,240),url:a.href})).filter(a=>a.title&&/^https?:/.test(a.url)).slice(0,100)})";
  let page=null;
  for(let i=0;i<10;i++){page=await edgeEvaluate(target,expression);if(page&&page.text&&page.text.trim().length>30)break;await new Promise(r=>setTimeout(r,1000));}
  if(!page||!page.text||page.text.trim().length<=30)throw new Error("Текст страницы не появился за 10 секунд. Возможно, сайт загружается или требует авторизации.");
  return {...page,text:page.text.slice(0,20000),links:(page.links||[]).slice(0,100),message:"Прочитаны заголовок, текст и ссылки активной страницы."};
}
async function scrollBrowserPage(site,direction,pixels) {
  if(!["up","down"].includes(direction))throw new Error("Направление прокрутки должно быть up или down.");
  const amount=Math.max(100,Math.min(1800,Number(pixels)||700))*(direction==="up"?-1:1);
  const target=await activeSiteTarget(site||"current");
  const result=await edgeEvaluate(target,"(()=>{window.scrollBy({top:"+amount+",left:0,behavior:'instant'});return {scrollY:window.scrollY,scrollHeight:document.documentElement.scrollHeight,viewport:window.innerHeight};})()");
  return {success:true,...result,message:"Страница прокручена "+(direction==="down"?"вниз":"вверх")+". Можно повторно прочитать загруженное содержимое."};
}
async function waitBrowserPage(site,seconds) {
  const delay=Math.max(1,Math.min(10,Number(seconds)||2));
  await activeSiteTarget(site||"current");
  await new Promise(resolve=>setTimeout(resolve,delay*1000));
  return await readActiveBrowserPage(site||"current");
}

async function openBrowserUrl(input) {
  const parsed=new URL(await assertPublicBrowserUrl(input)),targets=await edgeTargets();
  const target=targets.find(t=>t.id===activeBrowserTargetId)||targets.find(t=>{try{return ["http:","https:"].includes(new URL(t.url).protocol);}catch{return false;}});
  if(!target)throw new Error("Не найдена активная вкладка Edge Cosmos. Сначала открой Edge кнопкой Cosmos Assistant.");
  activeBrowserTargetId=target.id;
  await edgeEvaluate(target,"location.href = "+JSON.stringify(parsed.href));
  return {success:true,url:parsed.href,message:"Открыта ссылка в активной вкладке Edge Cosmos. Новая вкладка не создавалась."};
}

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
  const map={hh:["hh.ru"],avito:["avito.ru"],telegram:["telegram.org","t.me","web.telegram.org"],vk:["vk.com","vk.ru"],github:["github.com"]};
  if(map[site])return map[site];if(site==="current")return null;
  const raw=String(site||"").trim().toLowerCase().replace(/^https?:\/\//,"");
  const host=raw.split(/[/:?#]/,1)[0].replace(/^www\./,"");
  if(host.length<=253&&host.includes(".")&&host.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return [host];
  return null;
}
async function activeSiteTarget(site) {
  const domains=siteDomains(site);
  if(site!=="current"&&!domains)throw new Error("Укажи current или домен открытой вкладки.");
  const deadline=Date.now()+12000;
  let lastTabs=[];
  while(Date.now()<=deadline){
    lastTabs=await edgeTargets();
    const tracked=lastTabs.find(x=>x.id===activeBrowserTargetId);
    if(site==="current"){
      const target=tracked||lastTabs.find(x=>{try{return ["http:","https:"].includes(new URL(x.url).protocol);}catch{return false;}});
      if(target){validatePublicUrl(target.url);activeBrowserTargetId=target.id;return target;}
    }else{
      const matches=lastTabs.filter(t=>{try{const h=new URL(t.url).hostname.toLowerCase().replace(/^www\./,"");return domains.some(d=>h===d||h.endsWith("."+d));}catch{return false;}});
      const target=matches.find(x=>x.id===activeBrowserTargetId)||matches[0];
      if(target){activeBrowserTargetId=target.id;return target;}
    }
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  if(site==="current")throw new Error("Не найдена активная вкладка Edge Cosmos. Открой сайт и повтори действие.");
  const tracked=lastTabs.find(x=>x.id===activeBrowserTargetId);
  throw new Error("Вкладка Edge ещё не перешла на "+site+" за 12 секунд."+(tracked?" Текущий адрес: "+tracked.url:""));
}

async function clickBrowserElement(site,text,confirmed) {
  const label=String(text||"").trim();
  if(!label||label.length>200) throw new Error("Укажи подпись или часть текста элемента (до 200 символов).");
  const target=await activeSiteTarget(site);
  const inspect=function(wanted,debugEnabled) {
    const norm=v=>String(v||"").replace(/\s+/g," ").trim().replace(/[：:]+$/,"").toLocaleLowerCase();
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const allElements=[...document.querySelectorAll("*")];
    const nodes=[...document.querySelectorAll("button,a,[role='button'],[role='link'],input[type='button'],input[type='submit'],[tabindex]:not([tabindex='-1'])")].filter(visible);
    const ranked=nodes.map(el=>{
      const names=[el.innerText,el.textContent,el.getAttribute("aria-label"),el.getAttribute("title"),el.getAttribute("alt"),el.value].filter(Boolean).map(norm);
      const exact=names.some(v=>v===norm(wanted)),partial=names.some(v=>v.includes(norm(wanted)));
      return {el,score:exact?100:partial?60:0,names};
    }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    const describe=(item,index,full)=>{
      const el=item.el,r=el.getBoundingClientRect(),s=getComputedStyle(el),parent=el.parentElement;
      let checkVisibility=null;
      try{checkVisibility=typeof el.checkVisibility==="function"?el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}):null;}catch{}
      const x=Math.round(r.x),y=Math.round(r.y),width=Math.round(r.width),height=Math.round(r.height);
      const signature=[el.tagName.toLowerCase(),norm(el.innerText||el.textContent||el.value||""),x,y,width,height].join("|");
      const data={ref:"dom:"+allElements.indexOf(el)+":"+signature,domIndex:allElements.indexOf(el),tag:el.tagName.toLowerCase(),role:el.getAttribute("role")||"",names:item.names,score:item.score,rect:{x,y,width,height},inViewport:r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight,checkVisibility,parent:parent?parent.tagName.toLowerCase()+(parent.id?"#"+parent.id:""):null,ancestorOfOther:false};
      if(full)data.htmlSnippet=String(el.outerHTML||"").slice(0,200);
      return data;
    };
    if(!ranked.length)return {ok:false,error:"Не найден элемент. Видимые доступные элементы: "+JSON.stringify(nodes.slice(0,15).map(el=>({tag:el.tagName.toLowerCase(),role:el.getAttribute("role")||"",text:(el.innerText||el.textContent||"").trim().slice(0,100),ariaLabel:el.getAttribute("aria-label")||"",title:el.getAttribute("title")||""})))};
    const ambiguous=ranked.length>1&&ranked[0].score===ranked[1].score;
    if(ambiguous){
      const candidates=ranked.slice(0,12).map((item,index)=>describe(item,index,true));
      const pairs=[];
      for(let i=0;i<ranked.length&&i<12;i++)for(let j=i+1;j<ranked.length&&j<12;j++){
        const a=ranked[i].el,b=ranked[j].el;
        const relation=a.contains(b)?"a-contains-b":b.contains(a)?"b-contains-a":"independent";
        if(relation!=="independent"){candidates[i].ancestorOfOther=true;candidates[j].ancestorOfOther=true;}
        pairs.push({a:candidates[i].ref,b:candidates[j].ref,relation});
      }
      return {ok:false,error:"Найдено несколько подходящих элементов.",diagnostic:{error:"AMBIGUOUS",wanted:norm(wanted),debugEnabled:!!debugEnabled,candidates,pairs}};
    }
    const selected=ranked[0],el=selected.el;
    return {ok:true,href:el.tagName==="A"&&el.href?el.href:null,tag:el.tagName.toLowerCase(),text:(el.innerText||el.textContent||el.value||"").trim().slice(0,180),candidate:describe(selected,0,!!debugEnabled)};
  };
  const debugEnabled=process.env.COSMOS_BROWSER_DEBUG==="1";
  const inspected=await edgeEvaluate(target,"("+inspect.toString()+")("+JSON.stringify(label)+","+JSON.stringify(debugEnabled)+")");
  if(!inspected||!inspected.ok){
    const error=new Error(inspected&&inspected.error||"Не удалось найти элемент.");
    if(inspected&&inspected.diagnostic){error.code=inspected.diagnostic.error;error.details=inspected.diagnostic;}
    throw error;
  }
  const safeHref=inspected.href?await assertPublicBrowserUrl(inspected.href):null;
  const action=function(wanted,approved,expectedHref) {
    const norm=v=>String(v||"").replace(/\s+/g," ").trim().replace(/[：:]+$/,"").toLocaleLowerCase();
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const nodes=[...document.querySelectorAll("button,a,[role='button'],[role='link'],input[type='button'],input[type='submit'],[tabindex]:not([tabindex='-1'])")].filter(visible);
    const ranked=nodes.map(el=>{
      const names=[el.innerText,el.textContent,el.getAttribute("aria-label"),el.getAttribute("title"),el.getAttribute("alt"),el.value].filter(Boolean).map(norm);
      const exact=names.some(v=>v===norm(wanted)),partial=names.some(v=>v.includes(norm(wanted)));
      return {el,score:exact?100:partial?60:0};
    }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    if(!ranked.length)return {ok:false,error:"Элемент исчез до нажатия; обнови страницу и повтори."};
    if(ranked.length>1&&ranked[0].score===ranked[1].score)return {ok:false,error:"После повторной проверки найдено несколько элементов; нажатие отменено."};
    const el=ranked[0].el,txt=[el.innerText,el.getAttribute("aria-label"),el.title,el.value].filter(Boolean).join(" ");
    if(el.tagName==="A"&&el.href!==expectedHref)return {ok:false,error:"Адрес ссылки изменился после проверки; нажатие отменено."};
    const riskyLabel=/(отправ|опубликов|публикац|удал|купить|оплат|плат[её]ж|отклик|заказать|заказ|оформ|подпис|лайк|сохран|измен|обнов|добав|корзин|избран|активир|включ|выключ|присоедин|поделиться|приглас|регист|готов|заверш|принять|соглас|отказ|войти|выход|применить|подтверд|send|publish|delete|remove|buy|pay|checkout|order|purchase|apply|submit|confirm|accept|approve|reject|decline|agree|consent|login|logout|sign in|sign out|subscribe|follow|like|save|change|update|add|cart|favorite|wishlist|activate|enable|disable|join|share|invite|register|done|complete|finish|okay|ok)/i.test(txt)||/^(ок|готово)$/i.test(txt);
    const safeLabel=/^(назад|далее|впер[её]д|предыдущ(ая|ий)|следующ(ая|ий)|back|next|previous|close|закрыть|отмена|cancel|play|pause|поиск|search|фильтр|filter|сортир|sort|показать|show|скрыть|hide|развернуть|свернуть|expand|collapse)(?:\s|$|[.:!])/i.test(txt);
    const riskyHref=/(?:add|cart|checkout|buy|purchase|payment|pay|delete|remove|unsubscribe|subscribe|follow|like|save|bookmark|share|invite|join|order|apply|submit|confirm|accept|approve|reject|decline|agree|consent|activate|disable|enable|update|change|edit|create|send|publish|upload|login|logout|register|отправ|оплат|корзин|купить|удал|заказ|оформ|подпис|отклик|сохран|измен|создат|добав|активир|включ|выключ)/i.test(expectedHref||"");
    const navigationLink=el.tagName==="A"&&!!expectedHref&&!el.closest("form")&&!riskyLabel&&!riskyHref;
    const safeReadOnly=!riskyLabel&&(safeLabel||navigationLink||el.getAttribute("role")==="tab"||el.hasAttribute("aria-expanded"));
    const submit=el.matches("input[type='submit'],button[type='submit']");
    if((submit||!safeReadOnly)&&!approved)return {ok:false,code:"CONFIRMATION_REQUIRED",confirmationRequired:true,error:"Это действие требует отдельного подтверждения пользователя."};
    if(el.tagName==="A"&&expectedHref)el.target="_self";
    el.click();return {ok:true,message:"Нажат элемент: "+txt.slice(0,180),href:expectedHref||null};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(label)+","+(confirmed===true?"true":"false")+","+JSON.stringify(safeHref)+")");
  if(!result||!result.ok){const error=new Error(result&&result.error?result.error:"Не удалось нажать элемент.");if(result&&result.code)error.code=result.code;throw error;}
  if(inspected.candidate)result.candidate=inspected.candidate;
  return result;
}
async function typeBrowserText(site,field,value) {
  const label=String(field||"").trim(),content=String(value==null?"":value);
  if(!label||label.length>200)throw new Error("Укажи подпись, placeholder или имя поля.");
  if(content.length>12000)throw new Error("Текст превышает 12000 символов.");
  const target=await activeSiteTarget(site);
  const action=function(wanted,text) {
    const norm=v=>String(v||"").replace(/\s+/g," ").trim().replace(/[：:]+$/,"").toLocaleLowerCase();
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const fields=[...document.querySelectorAll("input:not([type='password']):not([type='hidden']):not([type='file']):not([type='checkbox']):not([type='radio']),textarea,[contenteditable='true']")].filter(visible);
    const describe=el=>{
      const labels=el.labels?[...el.labels].map(x=>x.innerText).join(" "):"";
      const labelledBy=(el.getAttribute("aria-labelledby")||"").split(/\\s+/).map(id=>document.getElementById(id)?.innerText||"").join(" ");
      return [labels,labelledBy,el.getAttribute("aria-label"),el.getAttribute("placeholder"),el.getAttribute("name"),el.getAttribute("id"),el.getAttribute("title"),el.closest("label")?.innerText].filter(Boolean);
    };
    const ranked=fields.map(el=>{
      const names=describe(el),normalized=names.map(norm);
      const exact=normalized.some(v=>v===norm(wanted));
      const partial=normalized.some(v=>v.includes(norm(wanted))||norm(wanted).includes(v));
      return {el,names,score:exact?100:partial?60:0};
    }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    if(!ranked.length){
      const available=fields.slice(0,12).map(el=>({tag:el.tagName.toLowerCase(),type:el.type||"",name:el.getAttribute("name")||"",placeholder:el.getAttribute("placeholder")||"",ariaLabel:el.getAttribute("aria-label")||"",label:el.labels?[...el.labels].map(x=>x.innerText.trim()).join(" "):""}));
      return {ok:false,error:"Поле не найдено. Видимые доступные поля: "+JSON.stringify(available)};
    }
    if(ranked.length>1&&ranked[0].score===ranked[1].score)return {ok:false,error:"Найдено несколько подходящих полей: "+JSON.stringify(ranked.slice(0,8).map(x=>x.names))};
    const el=ranked[0].el;
    if(el.disabled||el.readOnly||el.getAttribute("aria-disabled")==="true")return {ok:false,error:"Поле недоступно для ввода."};
    el.focus();
    if(el.isContentEditable){el.textContent=text;el.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));}
    else {const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(setter)setter.call(el,text);else el.value=text;el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));}
    const readBack=String(el.isContentEditable?el.textContent:el.value??"");
    const verified=readBack===text;
    return {ok:verified,message:verified?"Текст введён и прочитан обратно из поля «"+wanted+"». Форма не отправлялась.":"Значение установлено, но проверка чтением не совпала.",field:wanted,valueWritten:text,valueReadBack:readBack,verified};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(label)+","+JSON.stringify(content)+")");
  if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось подтвердить ввод текста.");
  return result;
}

async function setBrowserControl(site,field,value,confirmed){
 const wanted=String(field||"").trim(),choice=String(value||"").trim();if(!wanted||!choice)throw new Error("Укажи подпись поля и значение.");const safeControl=/^(поиск|search|фильтр|filter|сортир|sort|показать|show|скрыть|hide)$/i.test(wanted);
 const target=await activeSiteTarget(site);
 const action=function(wanted,choice,approved,allowSafeFilter){
  const norm=v=>String(v||"").replace(/\s+/g," ").trim().toLocaleLowerCase(),visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
  const labelText=el=>(el.labels?[...el.labels].map(x=>x.innerText).join(" "):"");
  const controls=[...document.querySelectorAll("select,input[type='checkbox'],input[type='radio']")].filter(visible);
  const matches=controls.filter(el=>[el.getAttribute("aria-label"),el.getAttribute("name"),el.getAttribute("id"),el.getAttribute("title"),labelText(el),el.closest("fieldset")?.querySelector("legend")?.innerText].some(v=>norm(v)===norm(wanted)));
  if(!matches.length)return {ok:false,error:"Не найден select/checkbox/radio с такой подписью."};
  const unique=[...new Set(matches)];
  if(unique.length>1&&unique.every(x=>x.type!=="radio"))return {ok:false,error:"Найдено несколько элементов с такой подписью."};
  const el=unique[0];
  if(!approved&&!(allowSafeFilter&&el.tagName==="SELECT"))return {ok:false,code:"CONFIRMATION_REQUIRED",error:"Изменение этого элемента управления может сохранить настройку на сайте."};
  if(el.tagName==="SELECT"){
   const opts=[...el.options].filter(o=>norm(o.textContent)===norm(choice)||norm(o.value)===norm(choice));
   if(opts.length!==1)return {ok:false,error:"Не найден однозначный вариант списка: "+choice};
   el.value=opts[0].value;el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));
   return {ok:true,message:"В списке «"+wanted+"» выбрано: "+opts[0].textContent.trim()};
  }
  if(el.type==="checkbox"){
   const yes=/^(true|1|yes|да|checked|on)$/i.test(choice),no=/^(false|0|no|нет|unchecked|off)$/i.test(choice);
   if(!yes&&!no&&choice.toLowerCase()!=="toggle")return {ok:false,error:"Для checkbox укажи да/нет или toggle."};
   const next=choice.toLowerCase()==="toggle"?!el.checked:yes;
   const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"checked")?.set;if(setter)setter.call(el,next);else el.checked=next;
   el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));
   return {ok:true,message:"Флажок «"+wanted+"»: "+(next?"установлен":"снят")};
  }
  const radios=unique.filter(x=>x.type==="radio"),radio=radios.find(x=>norm(x.value)===norm(choice)||norm(labelText(x))===norm(choice)||norm(x.closest("label")?.innerText)===norm(choice));
  if(!radio)return {ok:false,error:"В группе radio не найден вариант: "+choice};
  radio.click();return {ok:true,message:"Выбран вариант «"+choice+"» для поля «"+wanted+"»"};
 };
 const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(wanted)+","+JSON.stringify(choice)+","+(confirmed===true?"true":"false")+","+(safeControl?"true":"false")+")");
 if(!result||!result.ok){const error=new Error(result&&result.error||"Не удалось изменить поле.");if(result&&result.code)error.code=result.code;throw error;}return result;
}

async function controlBrowserMedia(site,mode) {
  if(!["play","pause","toggle"].includes(mode))throw new Error("Разрешены только play, pause и toggle.");
  const target=await activeSiteTarget(site);
  const action=function(mode) {
    const visible=el=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();return s.visibility!=="hidden"&&s.display!=="none"&&r.width>0&&r.height>0;};
    const videos=[...document.querySelectorAll("video")].filter(visible),audios=[...document.querySelectorAll("audio")].filter(el=>Boolean(el.currentSrc||el.src||el.readyState>0));const list=[...audios,...videos].sort((a,b)=>{const score=el=>(el.readyState>=2?100:0)+(el.currentSrc||el.src?20:0)+(el.paused?0:10)+(el.getBoundingClientRect().width*el.getBoundingClientRect().height>0?5:0);return score(b)-score(a);});
    if(!list.length)return {ok:false,error:"На вкладке не найден видимый audio/video элемент."};
    const el=list[0],play=mode==="play"||(mode==="toggle"&&el.paused);
    if(play)return Promise.resolve(el.play()).then(()=>({ok:true,message:"Воспроизведение запущено."}),e=>({ok:false,error:"Браузер не разрешил запуск: "+(e&&e.message?e.message:"ошибка")}));
    el.pause();return {ok:true,message:"Воспроизведение остановлено."};
  };
  const result=await edgeEvaluate(target,"("+action.toString()+")("+JSON.stringify(mode)+")");
  if(!result||!result.ok)throw new Error(result&&result.error?result.error:"Не удалось управлять воспроизведением.");
  return result;
}



function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripSearchMarkup(value) {
  return decodeHtml(String(value || "").replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ").trim();
}

function searchAnchorAttributes(tag) {
  const attrs = {};
  for (const match of tag.matchAll(/([a-z_:][-a-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    attrs[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

function extractSearchResults(html, engine) {
  const candidates = [];
  if (engine === "duckduckgo") {
    const re = /<a\b[^>]*>[\s\S]*?<\/a>/gi;
    for (const match of html.matchAll(re)) {
      const tag = match[0], attrs = searchAnchorAttributes(tag);
      if (!/(^|\s)result__a(\s|$)/i.test(attrs.class || "")) continue;
      const title = stripSearchMarkup(tag.replace(/^<a\b[^>]*>/i, "").replace(/<\/a>\s*$/i, ""));
      if (attrs.href && title) candidates.push({ href: attrs.href, title, index: match.index });
    }
  } else if (engine === "bing") {
    const blocks = html.match(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][\s\S]*?<\/li>/gi) || [];
    for (const block of blocks) {
      const match = block.match(/<h2\b[^>]*>\s*<a\b[^>]*>[\s\S]*?<\/a>/i);
      if (!match) continue;
      const anchor = match[0].match(/<a\b[^>]*>/i)?.[0] || "";
      const attrs = searchAnchorAttributes(anchor);
      const title = stripSearchMarkup(match[0].replace(/^<h2\b[^>]*>\s*<a\b[^>]*>/i, "").replace(/<\/a>[\s\S]*$/i, ""));
      const caption = block.match(/<div\b[^>]*class=["'][^"']*b_caption[^"']*["'][^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i);
      const snippet = caption ? stripSearchMarkup(caption[1]).slice(0, 600) : "";
      if (attrs.href && title) candidates.push({ href: attrs.href, title, snippet });
    }
  }

  const results = [];
  for (const item of candidates) {
    try {
      let href = item.href;
      const parsed = new URL(href, engine === "bing" ? "https://www.bing.com" : "https://duckduckgo.com");
      if (engine === "duckduckgo" && /(^|\.)duckduckgo\.com$/i.test(parsed.hostname) && parsed.searchParams.has("uddg")) {
        href = parsed.searchParams.get("uddg");
      }
      const valid = validatePublicUrl(href);
      if (!results.some(result => result.url === valid.href)) {
        let snippet = item.snippet || "";
        if (!snippet && engine === "duckduckgo") {
          const nearby = html.slice(item.index, Math.min(html.length, item.index + 2200));
          const found = nearby.match(/<(?:a|div)\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div)>/i);
          if (found) snippet = stripSearchMarkup(found[1]).slice(0, 600);
        }
        results.push({ title: item.title, url: valid.href, snippet });
      }
      if (results.length >= 12) break;
    } catch {}
  }
  return results;
}

async function searchInternet(query) {
  const q = String(query || "").trim();
  if (!q || q.length > 300) throw new Error("Поисковый запрос должен содержать от 1 до 300 символов.");

  const engines = [
    { name: "duckduckgo", url: "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q) },
    { name: "bing", url: "https://www.bing.com/search?q=" + encodeURIComponent(q) }
  ];
  const diagnostics = [];

  for (const engine of engines) {
    try {
      const response = await fetch(engine.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
        },
        redirect: "follow",
        signal: AbortSignal.timeout(20000)
      });
      const html = (await response.text()).slice(0, 1500000);
      const challenge = /captcha|unusual traffic|automated queries|verify you are human|вы не робот/i.test(html.slice(0, 30000));
      diagnostics.push({
        engine: engine.name,
        status: response.status,
        finalUrl: response.url,
        bytes: Buffer.byteLength(html),
        challenge
      });
      if (!response.ok || challenge) continue;

      const results = extractSearchResults(html, engine.name);
      if (results.length) {
        return {
          query: q,
          searchEngine: engine.name,
          results,
          diagnostics,
          message: "Найдены веб-результаты; проверь первоисточники перед использованием."
        };
      }
    } catch (error) {
      diagnostics.push({
        engine: engine.name,
        error: String(error?.name || "Error") + ": " + String(error?.message || error).slice(0, 240)
      });
    }
  }

  return {
    query: q,
    results: [],
    diagnostics,
    message: "Поисковые источники не вернули распознаваемые результаты. Проверь статус, перенаправление и доступность сети."
  };
}
async function runPythonOfficeTask(action,payload){
 const python=process.env.COSMOS_PYTHON||path.join(__dirname,"..",".venv-gpt2giga","Scripts","python.exe");
 const script=path.join(__dirname,"office_documents.py");
 if(!fs.existsSync(script))throw new Error("Не найден модуль создания Office-документов: "+script);
 if(!fs.existsSync(python))throw new Error("Не найден Python из окружения Cosmos: "+python);
 const id=crypto.randomUUID(),input=path.join(DATA_DIR,"office-"+id+".json");
 await fs.promises.writeFile(input,JSON.stringify(payload),{encoding:"utf8",flag:"wx"});
 try{
  const output=await new Promise((resolve,reject)=>{
   const child=spawn(python,[script,action,input],{windowsHide:true});
   let stdout="",stderr="",done=false;
   const timer=setTimeout(()=>{if(!done){done=true;child.kill();reject(new Error("Создание документа не завершилось за 90 секунд."));}},90000);
   child.stdout.on("data",chunk=>stdout+=chunk.toString("utf8"));
   child.stderr.on("data",chunk=>stderr+=chunk.toString("utf8"));
   child.on("error",error=>{if(!done){done=true;clearTimeout(timer);reject(error);}});
   child.on("close",code=>{if(done)return;done=true;clearTimeout(timer);if(code!==0)return reject(new Error((stderr||stdout||"Python Office завершился с ошибкой.").trim().slice(0,2500)));resolve(stdout.trim());});
  });
  const line=output.split(/\r?\n/).filter(Boolean).pop();
  const result=JSON.parse(line||"{}");
  if(!result.success)throw new Error(result.error||"Не удалось создать Office-документ.");
  return result;
 }finally{await fs.promises.rm(input,{force:true}).catch(()=>{});}
}
async function runPowerShellTask(script,payload){if(process.platform!=="win32")throw new Error("Office-действия доступны только в Windows.");const id=crypto.randomUUID(),sp=path.join(DATA_DIR,"task-"+id+".ps1"),pp=path.join(DATA_DIR,"task-"+id+".json");await fs.promises.writeFile(sp,script,{encoding:"utf8",flag:"wx"});await fs.promises.writeFile(pp,JSON.stringify(payload),{encoding:"utf8",flag:"wx"});try{const out=await new Promise((resolve,reject)=>{const c=spawn("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-STA","-ExecutionPolicy","Bypass","-File",sp,pp],{windowsHide:true});let stdout="",stderr="",done=false;const timer=setTimeout(()=>{if(!done){done=true;c.kill();reject(new Error("Office не завершил задачу за 120 секунд."));}},120000);c.stdout.on("data",x=>stdout+=x.toString("utf8"));c.stderr.on("data",x=>stderr+=x.toString("utf8"));c.on("error",e=>{if(!done){done=true;clearTimeout(timer);reject(e);}});c.on("close",code=>{if(done)return;done=true;clearTimeout(timer);if(code!==0)return reject(new Error((stderr||stdout||"Ошибка PowerShell").trim().slice(0,2000)));resolve(stdout.trim());});});const line=out.split(/\r?\n/).filter(Boolean).pop();return JSON.parse(line.replace(/^\uFEFF/,""));}finally{await fs.promises.rm(sp,{force:true}).catch(()=>{});await fs.promises.rm(pp,{force:true}).catch(()=>{});}}
async function prepareWorkingOutput(inputPath,exts){const target=safePath(inputPath),ext=path.extname(target).toLowerCase();if(!exts.includes(ext))throw new Error("Формат должен быть: "+exts.join(", "));const parent=path.dirname(target);if(!isInsideSearchRoots(parent))throw new Error("Путь должен находиться в рабочей папке Cosmos.");await fs.promises.mkdir(parent,{recursive:true});if(!isInsideSearchRoots(await fs.promises.realpath(parent)))throw new Error("Папка назначения вне рабочих каталогов.");let backupPath=null;try{const st=await fs.promises.lstat(target);if(st.isSymbolicLink()||!st.isFile())throw new Error("Целевой путь не является обычным файлом.");const dir=path.join(DATA_DIR,"backups");await fs.promises.mkdir(dir,{recursive:true});backupPath=path.join(dir,Date.now()+"-"+crypto.randomUUID().slice(0,8)+"-"+path.basename(target)+".bak");await fs.promises.copyFile(target,backupPath);}catch(e){if(e.code!=="ENOENT")throw e;}return {target,ext,backupPath};}
const READ_OFFICE_SCRIPT="[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$ErrorActionPreference='Stop'\n$p=Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json\n$ext=[IO.Path]::GetExtension($p.path).ToLowerInvariant();$text=''\nswitch($ext){\n {$_ -in '.docx','.doc','.rtf','.pdf'} {$app=New-Object -ComObject Word.Application;try{$app.Visible=$false;$app.DisplayAlerts=0;$doc=$app.Documents.Open($p.path,$false,$true,$false);$text=$doc.Content.Text;$doc.Close($false)}finally{$app.Quit()}}\n {$_ -in '.pptx','.ppt'} {$app=New-Object -ComObject PowerPoint.Application;try{$pres=$app.Presentations.Open($p.path,$true,$false,$false);$list=New-Object System.Collections.Generic.List[string];foreach($slide in $pres.Slides){$list.Add('СЛАЙД '+$slide.SlideNumber);foreach($shape in $slide.Shapes){try{if($shape.HasTextFrame -and $shape.TextFrame.HasText){$list.Add($shape.TextFrame.TextRange.Text)}}catch{}}};$text=$list -join [Environment]::NewLine;$pres.Close()}finally{$app.Quit()}}\n {$_ -in '.xlsx','.xls'} {$app=New-Object -ComObject Excel.Application;try{$app.Visible=$false;$app.DisplayAlerts=$false;$book=$app.Workbooks.Open($p.path,0,$true);$list=New-Object System.Collections.Generic.List[string];foreach($sheet in $book.Worksheets){$list.Add('ЛИСТ '+$sheet.Name);$used=$sheet.UsedRange;for($r=1;$r -le [Math]::Min($used.Rows.Count,200);$r++){$row=New-Object System.Collections.Generic.List[string];for($c=1;$c -le [Math]::Min($used.Columns.Count,30);$c++){$v=[string]$used.Cells.Item($r,$c).Text;if($v){$row.Add($v)}};if($row.Count){$list.Add($row -join ' | ')}}};$text=$list -join [Environment]::NewLine;$book.Close($false)}finally{$app.Quit()}}\n default{throw 'Формат не поддерживается.'}\n}\n[Console]::WriteLine((ConvertTo-Json -Compress @{path=$p.path;content=$text.Substring(0,[Math]::Min($text.Length,45000))}))";
const CREATE_WORD_SCRIPT="[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$ErrorActionPreference='Stop';$p=Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json;$app=New-Object -ComObject Word.Application\ntry{$app.Visible=$false;$app.DisplayAlerts=0;if(Test-Path -LiteralPath $p.path){$doc=$app.Documents.Open($p.path,$false,$false,$false);$doc.Content.Delete()}else{$doc=$app.Documents.Add()};$sel=$app.Selection\nif($p.title){$sel.Style='Title';$sel.TypeText([string]$p.title);$sel.TypeParagraph()}\nforeach($line in ([string]$p.content -split '[\\r\\n]+')){if($line -match '^# (.+)$'){$sel.Style='Heading 1';$sel.TypeText($Matches[1])}elseif($line -match '^## (.+)$'){$sel.Style='Heading 2';$sel.TypeText($Matches[1])}elseif($line -match '^- (.+)$'){$sel.Style='List Bullet';$sel.TypeText($Matches[1])}else{$sel.Style='Normal';$sel.TypeText($line)};$sel.TypeParagraph()}\n$doc.SaveAs2($p.path,12);$doc.Close($true)}finally{$app.Quit()}\n[Console]::WriteLine((ConvertTo-Json -Compress @{success=$true;path=$p.path}))";
const CREATE_PPT_SCRIPT="[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$ErrorActionPreference='Stop';$p=Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json;$app=New-Object -ComObject PowerPoint.Application\ntry{$app.Visible=-1;$pres=$app.Presentations.Add();$first=$pres.Slides.Add(1,1);$first.Shapes.Title.TextFrame.TextRange.Text=[string]$p.title;try{$first.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text='Подготовлено Cosmos Assistant'}catch{}\nforeach($item in $p.slides){$slide=$pres.Slides.Add($pres.Slides.Count+1,2);$slide.Shapes.Title.TextFrame.TextRange.Text=[string]$item.title;$body=$slide.Shapes.Placeholders.Item(2).TextFrame.TextRange;$body.Text=[string]$item.body;$body.Font.Size=22}\n$pres.SaveAs($p.path,24);$pres.Close()}finally{$app.Quit()}\n[Console]::WriteLine((ConvertTo-Json -Compress @{success=$true;path=$p.path;slides=$p.slides.Count}))";
async function readPcDocument(inputPath){const target=safePath(inputPath);if(!isInsideSearchRoots(target))throw new Error("Файл вне рабочих папок Cosmos.");const st=await fs.promises.stat(target);if(!st.isFile())throw new Error("Путь не является файлом.");const ext=path.extname(target).toLowerCase(),txt=[".txt",".md",".csv",".json",".log",".html",".htm",".js",".ts",".css",".xml",".yaml",".yml"];if(txt.includes(ext)){if(st.size>MAX_READ_BYTES)throw new Error("Текстовый файл больше 1 МБ.");return {path:target,content:(await fs.promises.readFile(target,"utf8")).slice(0,45000),message:"Документ прочитан."};}if(![".docx",".doc",".rtf",".pdf",".xlsx",".xls",".pptx",".ppt"].includes(ext))throw new Error("Формат не поддерживается.");if(st.size>20*1024*1024)throw new Error("Файл больше 20 МБ.");if(ext===".docx")return await runPythonOfficeTask("read_docx",{path:target});if(ext===".xlsx")return await runPythonOfficeTask("read_xlsx",{path:target});return await runPowerShellTask(READ_OFFICE_SCRIPT,{path:target});}
async function createOrEditDocument(inputPath,title,content){if(typeof content!=="string"||!content.trim()||content.length>100000)throw new Error("Текст документа должен быть от 1 до 100000 символов.");const info=await prepareWorkingOutput(inputPath,[".docx",".txt",".md"]);let verification=null;if(info.ext===".docx"){verification=await runPythonOfficeTask("docx",{path:info.target,title:String(title||"").slice(0,300),content});}else{const temp=info.target+"."+crypto.randomUUID()+".tmp";await fs.promises.writeFile(temp,(title?String(title)+"\n\n":"")+content,{encoding:"utf8",flag:"wx"});await fs.promises.rename(temp,info.target);}const stat=await fs.promises.stat(info.target);return {success:true,path:info.target,bytes:stat.size,backupPath:info.backupPath,verified:info.ext===".docx"?Boolean(verification&&verification.verified):true,verification,message:(info.backupPath?"Документ обновлён; копия: "+info.backupPath:"Документ создан: "+info.target)};}
async function createSpreadsheet(inputPath,title,sheetName,headers,rows){if(!Array.isArray(headers)||!headers.length||headers.length>50)throw new Error("Таблица должна содержать от 1 до 50 заголовков.");if(!Array.isArray(rows)||rows.length>10000)throw new Error("Таблица должна содержать не более 10000 строк.");const normalizedHeaders=headers.map(x=>String(x||"").slice(0,250));const normalizedRows=rows.map((row,index)=>{if(!Array.isArray(row)||row.length!==normalizedHeaders.length)throw new Error("Строка "+(index+1)+" должна содержать "+normalizedHeaders.length+" ячеек.");return row.map(x=>String(x==null?"":x).slice(0,2000));});const info=await prepareWorkingOutput(inputPath,[".xlsx"]);const verification=await runPythonOfficeTask("xlsx",{path:info.target,title:String(title||"").slice(0,250),sheetName:String(sheetName||"Лист1").slice(0,31),headers:normalizedHeaders,rows:normalizedRows});const stat=await fs.promises.stat(info.target);return {success:true,path:info.target,bytes:stat.size,rows:normalizedRows.length,columns:normalizedHeaders.length,backupPath:info.backupPath,verified:Boolean(verification&&verification.verified),verification,message:"Книга Excel создана и проверена чтением после сохранения: "+info.target};}
async function createPresentation(inputPath,title,slides){if(!Array.isArray(slides)||!slides.length||slides.length>30)throw new Error("Презентация должна содержать от 1 до 30 слайдов.");const data=slides.map((x,i)=>({title:String(x.title||("Слайд "+(i+1))).slice(0,200),body:String(x.body||"").slice(0,3500)}));if(data.reduce((n,x)=>n+x.title.length+x.body.length,0)>50000)throw new Error("Слишком большой объём презентации.");const info=await prepareWorkingOutput(inputPath,[".pptx"]);await runPowerShellTask(CREATE_PPT_SCRIPT,{path:info.target,title:String(title||"Презентация").slice(0,250),slides:data});return {success:true,path:info.target,backupPath:info.backupPath,message:"Презентация создана: "+info.target+(info.backupPath?"; копия: "+info.backupPath:"")};}
async function uploadBrowserFile(site,inputPath,selector){const target=await activeSiteTarget(site||"current"),file=safePath(inputPath);if(!isInsideSearchRoots(file))throw new Error("Файл должен быть в рабочей папке Cosmos.");const st=await fs.promises.lstat(file);if(st.isSymbolicLink()||!st.isFile()||st.size>25*1024*1024)throw new Error("Файл недоступен или больше 25 МБ.");const css=String(selector||"input[type=file]").trim();if(!css||css.length>300)throw new Error("Некорректный селектор загрузки.");const doc=await edgeCommand(target,"DOM.getDocument",{depth:-1,pierce:true}),found=await edgeCommand(target,"DOM.querySelectorAll",{nodeId:doc.root.nodeId,selector:css});if(!found.nodeIds||found.nodeIds.length!==1)throw new Error("Нужно однозначно определить одно поле загрузки.");await edgeCommand(target,"DOM.setFileInputFiles",{nodeId:found.nodeIds[0],files:[file]});return {success:true,path:file,message:"Файл прикреплён; форма не отправлена."};}
async function sendTelegramMessage(recipient,message,confirmed){const who=String(recipient||"").trim(),body=String(message||"");if(!who||!body.trim()||body.length>12000)throw new Error("Укажи получателя и текст сообщения.");if(confirmed!==true)throw requireConfirmationError("Отправка Telegram требует отдельного подтверждения пользователя.");const target=await activeSiteTarget("telegram"),fn=function(who,body){const norm=x=>String(x||"").replace(/\s+/g," ").trim().toLowerCase(),header=[...document.querySelectorAll("header,[class*='chat-info'],[class*='ChatInfo']")].map(x=>x.innerText||"").join(" ")+document.title;if(!norm(header).includes(norm(who)))return {ok:false,error:"Заголовок открытого чата не совпадает с получателем."};const vis=x=>{const s=getComputedStyle(x),r=x.getBoundingClientRect();return s.display!=="none"&&s.visibility!=="hidden"&&r.width>0&&r.height>0;},fields=[...document.querySelectorAll(".input-message-input,[contenteditable='true'],textarea")].filter(vis).filter(x=>!/(search|поиск)/i.test((x.getAttribute("placeholder")||"")+" "+(x.getAttribute("aria-label")||"")+" "+x.className));if(fields.length!==1)return {ok:false,error:"Поле сообщения не найдено однозначно."};const field=fields[0];field.focus();if(field.isContentEditable){field.textContent=body;field.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:body}));}else{const proto=field.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,set=Object.getOwnPropertyDescriptor(proto,"value")?.set;if(set)set.call(field,body);else field.value=body;field.dispatchEvent(new Event("input",{bubbles:true}));}const buttons=[...document.querySelectorAll("button,[role='button']")].filter(vis).filter(x=>/^(send|отправить)$/i.test((x.getAttribute("aria-label")||x.title||x.innerText||"").trim()));if(buttons.length!==1)return {ok:false,error:"Кнопка отправки не найдена однозначно; сообщение не отправлено."};buttons[0].click();return {ok:true,message:"Сообщение отправлено контакту "+who};};const result=await edgeEvaluate(target,"("+fn.toString()+")("+JSON.stringify(who)+","+JSON.stringify(body)+")");if(!result||!result.ok)throw new Error(result&&result.error||"Не удалось отправить сообщение.");return result;}

async function executeAgentTool(name, args) {
  if (name === "desktop_action" && (["click","click_right"].includes(String(args.action || "")) || (String(args.action || "") === "press_key" && String(args.key || "").toUpperCase() === "ENTER"))) {
    return registerPendingConfirmation(name, args, "Клик по рабочему столу может изменить состояние внешнего сайта. Подтверди координаты перед нажатием.");
  }
  if (name === "send_telegram_message" || name === "upload_browser_file") {
    return registerPendingConfirmation(name, args, "Внешняя отправка или передача файла требует одобрения пользователя.");
  }
  try {
    return await executeLocalFunction(name, args, { confirmed: false });
  } catch (error) {
    if (error && error.code === "CONFIRMATION_REQUIRED") {
      return registerPendingConfirmation(name, args, error.message);
    }
    throw error;
  }
}
async function executeConfirmedAgentTool(name, args) {
  return await executeLocalFunction(name, args, { confirmed: true });
}

function redactBridgeLogLine(value){
  return String(value||"")
    .replace(/(Токен доступа[^:\\r\\n]*:\\s*)\\S+/giu,"$1[REDACTED]")
    .replace(/(Bearer\\s+)[A-Za-z0-9._~+/=-]+/gi,"$1[REDACTED]")
    .replace(/((?:api[_-]?key|token|secret|password|credential)\\s*[=:]\\s*)[^\\s,;]+/gi,"$1[REDACTED]");
}
async function getBridgeLog(args={}){
  const maxLines=Math.max(10,Math.min(200,Number(args.lines)||80));
  const requested=String(args.stream||"both").toLowerCase();
  const streams=requested==="out"?["out"]:requested==="err"?["err"]:["out","err"];
  const logDir=path.resolve(__dirname,"..","cosmos-mastra-bridge-integration","workspace","launcher-logs");
  const files=[];
  for(const stream of streams){
    const name="bridge."+stream+".log",target=path.join(logDir,name);
    let raw="";
    try{raw=await fs.promises.readFile(target,"utf8");}
    catch(error){if(error.code!=="ENOENT")throw error;}
    const bounded=raw.length>1024*1024?raw.slice(-1024*1024):raw;
    const all=bounded.split(/\\r?\\n/).filter(Boolean);
    const selected=all.slice(-maxLines).map(redactBridgeLogLine);
    files.push({name,lines:selected,truncated:all.length>selected.length||raw.length>bounded.length});
  }
  return {ok:true,stream:requested,limitPerFile:maxLines,files,totalLines:files.reduce((n,f)=>n+f.lines.length,0),message:files.some(f=>f.lines.length)?"Последние строки журналов Bridge прочитаны; секреты замаскированы.":"Журналы Bridge пока отсутствуют или пусты."};
}

async function executeLocalFunction(name, args, context = {}) {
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
  if (name === "fetch_web_page") return await fetchWebPage(args.url);
  if (name === "read_pc_document") return await readPcDocument(args.path);
  if (name === "get_bridge_log") return await getBridgeLog(args);
  if (name === "create_or_edit_document") return await createOrEditDocument(args.path, args.title, args.content);
  if (name === "create_spreadsheet") return await createSpreadsheet(args.path,args.title,args.sheetName,args.headers,args.rows);
  if (name === "create_presentation") return await createPresentation(args.path, args.title, args.slides);
  if (name === "get_browser_tabs") return await browserUia.run("list_tabs", args);
  if (name === "switch_browser_tab") return await browserUia.run("switch_tab", args, context);
  if (name === "get_browser_controls") return await browserUia.run("snapshot", args);
  if (name === "click_browser_control") return await browserUia.run("click", args, context);
  if (name === "type_browser_control") return await browserUia.run("type", args, context);
  if (name === "press_browser_key_uia") return await browserUia.run("press_key", args, context);
  if (name === "scroll_browser_control") return await browserUia.run("scroll", args, context);
  if (name === "upload_browser_file") { if (context.confirmed !== true) throw requireConfirmationError("Прикрепление файла требует подтверждения пользователя."); return await uploadBrowserFile(args.site, args.path, args.selector); }
  if (name === "send_telegram_message") return await sendTelegramMessage(args.recipient, args.text, context.confirmed === true);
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
      word: "winword.exe",
      excel: "excel.exe",
      powerpoint: "powerpnt.exe"
    };
    let executable = allowed[app];
    if (app === "edge") executable = findEdgeExecutable();
    if (app === "chrome") {
      const chromeCandidates = [
        path.join(process.env["ProgramFiles"] || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
        path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
        path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe")
      ];
      executable = chromeCandidates.find(candidate => {
        try { return fs.statSync(candidate).isFile(); } catch { return false; }
      });
      if (!executable) throw new Error("Google Chrome не найден. Для работы с сайтами используй Edge Cosmos.");
    }
    if (!executable) throw new Error("Это приложение не входит в список разрешённых.");
    if (!["notepad", "calculator", "explorer", "edge", "chrome", "word", "excel", "powerpoint"].includes(app)) throw new Error("Это приложение не входит в список разрешённых.");
    const extra = [];
    if (app === "explorer" && args.path) {
      const target = safePath(args.path);
      if (!isInsideSearchRoots(target)) throw new Error("Проводник можно открывать только в рабочих папках Cosmos.");
      await fs.promises.access(target);
      extra.push(target);
    }
    await launchDetached(executable, extra);
    return { success: true, message: "Запущено приложение: " + app };
  }
  if (name === "get_browser_snapshot") return await getBrowserSnapshot(args.site || "current");
  if (name === "click_browser_ref") return await clickBrowserRef(args.site,args.snapshotId,args.ref,context.confirmed === true);
  if (name === "type_browser_ref") return await typeBrowserRef(args.site,args.snapshotId,args.ref,args.text);
  if (name === "press_browser_key") return await pressBrowserKey(args.site,args.key,context.confirmed === true);
  if (name === "read_browser_page") return await browserUia.run("read_page", args);
  if (name === "scroll_browser_page") return await scrollBrowserPage(args.site || "current", args.direction, args.pixels);
  if (name === "wait_browser_page") return await waitBrowserPage(args.site || "current", args.seconds);
  if (name === "click_browser_element") return await clickBrowserElement(args.site, args.text, context.confirmed === true);
  if (name === "type_browser_text") return await typeBrowserText(args.site, args.field, args.text);
  if (name === "set_browser_control") return await setBrowserControl(args.site, args.field, args.value, context.confirmed === true);
  if (name === "control_browser_media") return await controlBrowserMedia(args.site, args.action);
  if (name === "open_browser_url") return await openBrowserUrl(args.url);
  if (name === "open_website") return await openBrowserSite(args.url);
  if (name === "open_default_browser_url") {
    const targetUrl = await assertPublicBrowserUrl(args.url);
    const executable = findEdgeExecutable();
    if (!executable) throw new Error("Microsoft Edge не найден.");
    await launchDetached(executable, [targetUrl]);
    return { success: true, url: targetUrl, profile: "обычный профиль Edge", accessMode: "no-cdp" };
  }
  if (name === "desktop_action") {
    if ((["click","click_right"].includes(String(args.action || "")) || (String(args.action || "") === "press_key" && String(args.key || "").toUpperCase() === "ENTER")) && context.confirmed !== true) throw requireConfirmationError("Клик или Enter на рабочем столе требует подтверждения пользователя.");
    return await visionRuntime.performDesktopAction(args);
  }
  if (name === "get_desktop_windows") return await browserUia.run("list_windows", { desktopMode: true });
  if (name === "get_desktop_controls") return await browserUia.run("snapshot", { ...args, desktopMode: true });
  if (name === "click_desktop_control") return await browserUia.run("click", { ...args, desktopMode: true }, context);
  if (name === "type_desktop_control") return await browserUia.run("type", { ...args, desktopMode: true }, context);
  if (name === "press_desktop_key") return await browserUia.run("press_key", { ...args, desktopMode: true }, context);
  if (name === "scroll_desktop_control") return await browserUia.run("scroll", { ...args, desktopMode: true }, context);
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
      payload.parallel_tool_calls = false;
    }
  }
  const response = await fetch(providerUrl(modelConfig.provider, "/chat/completions"), {
    method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(90000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || data.message || ("Провайдер вернул HTTP " + response.status));
  return data;
}

function normalizeTranscript(input) {
  const systemMessages = input.filter(message => message && message.role === "system");
  const rest = input.filter(message => message && message.role !== "system");
  if (!systemMessages.length) return rest;
  const systemContent = systemMessages.map(message => String(message.content || "").trim()).filter(Boolean).join("\n\n");
  return [{ role: "system", content: systemContent }, ...rest];
}

function fallbackFromTrace(actions) {
  if (!actions.length) return "Задача не завершена: модель достигла лимита шагов, подтверждённых действий нет.";
  const lines = actions.map((action, index) =>
    (index + 1) + ". " + (action.ok ? "Выполнено: " : "Не выполнено: ") + String(action.summary || action.name || "действие")
  );
  return "Задача выполнена частично. Не удалось получить финальный ответ модели, поэтому привожу подтверждённую трассу действий:\n" +
    lines.join("\n") +
    "\n\nНе считайте неподтверждённые результаты выполненными. Проверьте состояние страницы или приложения перед продолжением.";
}

async function runAssistantTurn(messages) {
  const transcript = normalizeTranscript(messages);
  const actions = [];
  const repeatedFailures = new Map();
  let stopReason = "";
  let totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const data = await requestProvider(normalizeTranscript(transcript), true);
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
      const toolData = await executeLocalFunction(callName, args);
      result = { ok: true, data: toolData, error: null, hint: null };
      actions.push({ name: callName, ok: true, summary: toolData?.message || callName });
    } catch (error) {
      const messageText = error.message || "Инструмент завершился с ошибкой.";
      const errorCode = error.code || (/SNAPSHOT_EXPIRED|SNAPSHOT_STALE|REF_NOT_FOUND|STALE_REF|AMBIGUOUS|INTERNAL_ERROR/.exec(messageText)||[])[0] || "TOOL_ERROR";
      result = { ok: false, data: error.details || null, error: messageText, code: errorCode, hint: "Учти структурированные диагностические данные, если они приложены; не делай выводов о DOM без данных инструмента." };
      actions.push({ name: callName, ok: false, summary: messageText, code: errorCode, details: error.details || null });
      const failureKey = callName + ":" + errorCode;
      const failureCount = (repeatedFailures.get(failureKey) || 0) + 1;
      repeatedFailures.set(failureKey, failureCount);
      const threshold = errorCode === "INTERNAL_ERROR" ? 2 : 3;
      if (failureCount >= threshold) stopReason = "Остановка повторов: инструмент " + callName + " вернул " + errorCode + " " + failureCount + " раза за один ход. Этот путь заблокирован до следующего запроса.";
    }
    if (modernCall) {
      transcript.push({ ...message });
      transcript.push({ role: "tool", tool_call_id: modernCall.id, content: JSON.stringify(result) });
    } else {
      transcript.push({ role: "assistant", content: message.content || "", function_call: call,
        ...(message.functions_state_id ? { functions_state_id: message.functions_state_id } : {}) });
      transcript.push({ role: "function", name: callName, content: JSON.stringify(result) });
    }
    if (stopReason) break;
  }

  const finalTranscript = normalizeTranscript(transcript);
  if (stopReason) finalTranscript.push({ role: "user", content: "[Защита от цикла] " + stopReason + " Не вызывай повторно этот инструмент в текущем ходе. Подведи итог по подтверждённым действиям и ошибкам." });
  finalTranscript.push({
    role: "user",
    content: "[Завершение задачи] Лимит инструментальных шагов исчерпан. Сформируй итог только из уже полученных результатов. Перечисли подтверждённо выполненные действия, отдельно укажи ошибки и незавершённые шаги. Не вызывай инструменты и не утверждай, что непроверенное действие выполнено."
  });
  try {
    const finalData = await requestProvider(finalTranscript, false);
    const finalMessage = finalData.choices?.[0]?.message || {};
    const finalUsage = finalData.usage || {};
    totalUsage.prompt_tokens += Number(finalUsage.prompt_tokens || 0);
    totalUsage.completion_tokens += Number(finalUsage.completion_tokens || 0);
    totalUsage.total_tokens += Number(finalUsage.total_tokens || 0);
    return {
      text: (finalMessage.content || fallbackFromTrace(actions)) + (stopReason ? "\n\n" + stopReason : ""),
      model: finalData.model || modelConfig.model,
      usage: totalUsage,
      provider: modelConfig.provider,
      actions,
      limitReached: true
    };
  } catch {
    return {
      text: fallbackFromTrace(actions),
      model: modelConfig.model,
      usage: totalUsage,
      provider: modelConfig.provider,
      actions,
      limitReached: true,
      finalModelCallFailed: true
    };
  }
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
    if (req.method === "GET" && /^\/api\/agent\/confirmations\/[a-f0-9]{64}$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const item = getPendingConfirmation(id);
      if (!item) return send(res, 404, { error: "Подтверждение не найдено или срок его действия истёк.", code: "CONFIRMATION_NOT_FOUND" });
      return send(res, 200, { confirmationId: id, toolName: item.name, label: CONFIRMATION_LABELS[item.name] || "выполнить действие", args: item.args, expiresAt: new Date(item.expiresAt).toISOString() });
    }
    if (req.method === "POST" && url.pathname === "/api/agent/confirmations/execute") {
      const body = await readJson(req, 8000);
      const id = String(body.confirmationId || "");
      if (!/^[a-f0-9]{64}$/.test(id)) return send(res, 400, { error: "Некорректный confirmationId.", code: "INVALID_CONFIRMATION_ID" });
      const item = takePendingConfirmation(id);
      if (!item) return send(res, 410, { error: "Подтверждение отсутствует, уже использовано или истекло. Действие не выполнено.", code: "CONFIRMATION_EXPIRED_OR_USED" });
      const result = await executeConfirmedAgentTool(item.name, item.args);
      return send(res, 200, { result, toolName: item.name });
    }
    if (req.method === "POST" && url.pathname === "/api/agent/confirmations/cancel") {
      const body = await readJson(req, 8000);
      const id = String(body.confirmationId || "");
      if (!/^[a-f0-9]{64}$/.test(id)) return send(res, 400, { error: "Некорректный confirmationId.", code: "INVALID_CONFIRMATION_ID" });
      return send(res, 200, { cancelled: pendingConfirmations.delete(id) });
    }
    // Mastra integration: expose only the existing allow-listed local tools.
    if (req.method === "GET" && url.pathname === "/api/agent/tools") {
      return send(res, 200, { tools: LOCAL_FUNCTIONS.filter(tool => !tool.name.endsWith("_confirmed") && !LIVE_VISION_DISABLED_TOOLS.has(tool.name)), disabledTools: [...LIVE_VISION_DISABLED_TOOLS] });
    }
    if (req.method === "POST" && url.pathname === "/api/agent/tools/execute") {
      const body = await readJson(req, MAX_WRITE_BYTES);
      const name = String(body.name || "").trim();
      if (LIVE_VISION_DISABLED_TOOLS.has(name)) return send(res, 409, { error: "Этот инструмент отключён в режиме Live Vision. Используй обычный Edge и desktop_action.", code: "CDP_DISABLED_LIVE_VISION", tool: name });
      const definition = LOCAL_FUNCTIONS.find(tool => tool.name === name);
      if (!definition) return send(res, 400, { error: "Инструмент не разрешён." });
      const result = await executeAgentTool(name, body.args || {});
      return send(res, 200, { result });
    }
    if (req.method === "GET" && url.pathname === "/api/vision/status") return send(res, 200, visionRuntime.status());
    if (req.method === "GET" && url.pathname === "/api/vision/frame") return send(res, 200, await visionRuntime.waitForFrame(Number(url.searchParams.get("timeoutMs")) || 5000));
    if (req.method === "GET" && url.pathname === "/api/vision/stream") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-store",
        "connection": "keep-alive",
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff"
      });
      res.flushHeaders?.();
      visionRuntime.subscribeFrames(res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/vision/frame") {
      const frame = await readJson(req, 3 * 1024 * 1024);
      return send(res, 200, visionRuntime.setFrame(frame));
    }
    if (req.method === "POST" && url.pathname === "/api/vision/stop") return send(res, 200, visionRuntime.stopCapture());
    if (req.method === "GET" && url.pathname === "/api/status") {
      return send(res, 200, { ok: true, name: "Cosmos PC Bridge", version: "0.7.18",
        platform: process.platform, node: process.version, access: "limited-tools", roots: localRoots(), runtime: BRIDGE_RUNTIME_INFO,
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
      try { profileExists = (await fs.promises.stat(path.join(EDGE_USER_DATA_DIR, EDGE_PROFILE_DIRECTORY))).isDirectory(); } catch {}
      return send(res, 200, { profileExists, profilePath: path.join(EDGE_USER_DATA_DIR, EDGE_PROFILE_DIRECTORY), quickSites: Object.keys(BROWSER_SITES), accessMode: "public-http-https-no-cdp" });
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
    return send(res, 400, { error: error.message || "Ошибка операции.", code: error.code || "REQUEST_ERROR", ...(error.details !== undefined ? { details: error.details } : {}) });
  }
});

githubMonitor.start();
process.once("exit", visionRuntime.stopCapture);

server.listen(PORT, HOST, () => {
  if (process.platform === "win32") visionRuntime.startCapture();
  console.log("");
  console.log("Cosmos PC Bridge запущен: http://" + HOST + ":" + PORT);
  console.log("Токен доступа (не публикуйте и не отправляйте его): " + token);
  console.log("Файлы и Office: чтение документов, создание DOCX/PPTX и резервное копирование.");
  console.log("Edge Cosmos: публичные сайты, поиск в интернете, клики, формы, Telegram, VK media и загрузка файлов.");
  console.log("Остановка: Ctrl+C.");
  console.log("");
});