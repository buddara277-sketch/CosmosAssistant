import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const baseUrl = (process.env.COSMOS_MASTRA_URL || "http://127.0.0.1:8091").replace(/\/+$/, "");
const tokenPath = process.env.COSMOS_BRIDGE_TOKEN_FILE || path.join(os.homedir(), ".cosmos-pc-bridge", "access-token");
const token = (process.env.COSMOS_BRIDGE_TOKEN || await readFile(tokenPath, "utf8").catch(() => "")).trim();

if (!token) {
  throw new Error("Не найден токен авторизации Mastra. Проверь COSMOS_BRIDGE_TOKEN или файл " + tokenPath);
}

async function request(route, options = {}, timeout = 10000) {
  const response = await fetch(baseUrl + route, {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    },
    signal: AbortSignal.timeout(timeout)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error(route + " вернул не JSON (HTTP " + response.status + ")."); }
  if (!response.ok) {
    throw new Error(route + " завершился HTTP " + response.status + ": " + (data.error || data.message || "без описания"));
  }
  return data;
}

console.log("1/4 Проверяю Mastra, Bridge и GigaChat Proxy.");
const health = await request("/health");
assert.equal(health.ok, true, "Mastra health не подтвердил готовность.");
assert.equal(health.bridge?.online, true, "Windows Bridge недоступен из Mastra.");
assert.equal(health.proxy?.online, true, "GigaChat Proxy недоступен из Mastra.");
console.log("   Все три компонента доступны.");

console.log("2/4 Проверяю HTTP-first веб-цепочку через Mastra без браузера.");
const startedAt = Date.now();
const conversationId = "http-web-smoke-" + randomUUID();
const prompt = [
  "Это read-only интеграционный тест HTTP-first.",
  "Выполни строго два вызова инструментов и строго в указанном порядке:",
  '1) search_internet ровно один раз с query="Example Domain example.com".',
  '2) fetch_web_page ровно один раз с url="https://example.com/".',
  "Второй вызов выполни независимо от того, сколько результатов вернул поиск.",
  "Не вызывай open_website, open_browser_url, get_browser_snapshot, read_browser_page или любые другие инструменты.",
  "Не изменяй файлы, не открывай приложения и не выполняй никаких действий записи.",
  "После обоих вызовов кратко сообщи заголовок загруженной страницы и HTTP-статус."
].join(" ");

const chat = await request("/api/chat", {
  method: "POST",
  body: JSON.stringify({ conversationId, message: prompt, attachments: [] })
}, 240000);

assert.equal(chat.status, "complete", "HTTP-first задача не завершилась штатно: " + JSON.stringify(chat.approval || chat.error || chat));
assert.equal(Number(chat.toolCalls), 2, "Ожидалось ровно два HTTP-инструмента; фактически: " + chat.toolCalls);
console.log("   Mastra завершила задачу двумя вызовами.");

console.log("3/4 Проверяю журнал и отсутствие браузерных вызовов.");
const journal = await request("/api/journal?limit=300");
const events = journal.events || [];
const start = events.find(event =>
  event.event === "task_start" &&
  event.conversationId === conversationId &&
  Date.parse(event.at || "") >= startedAt
);
assert.ok(start?.taskId, "В журнале не найдена новая задача HTTP-first теста.");

const taskEvents = events.filter(event => event.taskId === start.taskId);
const chronologicalTaskEvents = [...taskEvents].sort((a, b) => Date.parse(a.at || "") - Date.parse(b.at || ""));
const successes = chronologicalTaskEvents.filter(event => event.event === "tool_success");
assert.deepEqual(successes.map(event => event.tool), ["search_internet", "fetch_web_page"],
  "Инструменты не выполнились строго в ожидаемом порядке.");

const page = successes[1].result;
assert.equal(page?.status, 200, "HTTP-загрузчик не подтвердил HTTP 200: " + JSON.stringify(page));
assert.match(String(page?.title || ""), /Example Domain/i, "Не получен ожидаемый заголовок example.com.");
assert.match(String(page?.text || ""), /Example Domain/i, "В извлечённом тексте нет содержимого example.com.");

const browserCalls = chronologicalTaskEvents.filter(event =>
  /^open_website$|^open_browser_url$|^get_browser_snapshot$|^read_browser_page$|^click_browser_|^type_browser_|^press_browser_key$/.test(String(event.tool || ""))
);
assert.equal(browserCalls.length, 0, "Тест неожиданно использовал браузерные инструменты: " + JSON.stringify(browserCalls));
console.log("   search_internet → fetch_web_page подтверждены; браузерные инструменты не вызывались.");

console.log("4/4 HTTP-first контрольный цикл подтверждён.");
console.log("PASS: Mastra -> Windows Bridge -> HTTP search -> HTTP page fetch -> Mastra.");
console.log("Conversation: " + conversationId);
