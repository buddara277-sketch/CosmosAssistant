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

console.log("1/4 Проверяю авторизованный Mastra API: " + baseUrl);
const health = await request("/health");
assert.equal(health.ok, true, "Mastra health не подтвердил готовность.");
assert.equal(health.bridge?.online, true, "Windows Bridge недоступен из Mastra.");
assert.equal(health.proxy?.online, true, "GigaChat Proxy недоступен из Mastra.");
console.log("   Mastra, Bridge и Proxy доступны.");

console.log("2/4 Запускаю сквозной вызов read-only инструмента через Mastra.");
const startedAt = Date.now();
const conversationId = "smoke-" + randomUUID();
const prompt = [
  "Это контрольный интеграционный тест №1. Обязательно вызови доступный инструмент search_pc_files ровно один раз.",
  'Передай ему аргумент query со значением "CosmosAssistant".',
  "Дождись результата инструмента и кратко сообщи, сколько результатов найдено.",
  "Не вызывай другие инструменты, не изменяй файлы и не открывай приложения."
].join(" ");

const chat = await request("/api/chat", {
  method: "POST",
  body: JSON.stringify({ conversationId, message: prompt, attachments: [] })
}, 240000);

assert.equal(chat.status, "complete", "Задача не завершилась штатно: " + JSON.stringify(chat.approval || chat.error || chat));
assert.ok(Number(chat.toolCalls) >= 1, "Mastra не выполнила ни одного инструмента.");
console.log("   Mastra завершила задачу; вызовов инструментов: " + chat.toolCalls + ".");

console.log("3/4 Проверяю журнал фактического исполнения на стороне Mastra.");
const journal = await request("/api/journal?limit=300");
const success = (journal.events || []).find(event =>
  event.event === "tool_success" &&
  event.tool === "search_pc_files" &&
  event.args?.query === "CosmosAssistant" &&
  Date.parse(event.at || "") >= startedAt
);
assert.ok(success, "В журнале нет подтверждённого успешного результата search_pc_files от этого теста.");
assert.ok(success.result && typeof success.result === "object", "Bridge не вернул структурированный результат инструмента.");
assert.ok(Array.isArray(success.result.results), "Bridge вернул неожиданный формат результата search_pc_files.");
console.log("   Найден tool_success с результатом Windows Bridge.");

console.log("4/4 Контрольный цикл подтверждён.");
console.log("PASS: Mastra API -> Mastra Agent -> Windows Bridge -> результат обратно в Mastra.");
console.log("Conversation: " + conversationId);
