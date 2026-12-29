import test from "node:test";
import assert from "node:assert/strict";
import {
  appendToolAudit,
  finalizeTaskAnswer,
  isToolFailure,
  recordToolFailure,
  requiresToolExecution
} from "../../cosmos-mastra-bridge-integration/scripts/mastra-execution-audit.mjs";

test("operational requests are marked as requiring tools", () => {
  assert.equal(requiresToolExecution("Найди активное окно браузера Edge и прочитай его заголовок."), true);
  assert.equal(requiresToolExecution("Выгрузи точные фрагменты исходного кода Windows Bridge."), true);
  assert.equal(requiresToolExecution("Сгенерируй картинку и сохрани её в Загрузки."), true);
  assert.equal(requiresToolExecution("Помоги найти файл проекта на компьютере."), true);
});

test("informational and writing-only prompts do not require execution tools", () => {
  assert.equal(requiresToolExecution("Как устроен поиск элементов через UI Automation?"), false);
  assert.equal(requiresToolExecution("Объясни, почему Edge не показывает поле ввода."), false);
  assert.equal(requiresToolExecution("Напиши короткое поздравление."), false);
});

test("an actionable task with zero tool calls cannot return the model's success claim", () => {
  const answer = finalizeTaskAnswer("Готово, окно найдено.", { calls: 0, requiresExecution: true });
  assert.match(answer, /^Не выполнено\./);
  assert.doesNotMatch(answer, /Готово, окно найдено/);
});

test("an actionable task with tool failures cannot return an unqualified success claim", () => {
  const task = { calls: 2, requiresExecution: true };
  recordToolFailure(task, "type_browser_control", "INPUT_READBACK_MISMATCH");
  const answer = finalizeTaskAnswer("Поиск выполнен успешно.", task);
  assert.match(answer, /^Действие не подтверждено\./);
  assert.match(answer, /INPUT_READBACK_MISMATCH/);
  assert.doesNotMatch(answer, /Поиск выполнен успешно/);
});

test("unverified dispatch is classified as a failure", () => {
  assert.equal(isToolFailure({ ok: false, code: "ACTION_SENT_UNVERIFIED", dispatchAttempted: true, verified: false }), true);
  assert.equal(isToolFailure({ ok: true, dispatchAttempted: true, verified: false }), true);
  assert.equal(isToolFailure({ ok: true, verified: true, value: "test" }), false);
  assert.equal(isToolFailure({ ok: true, result: "read-only snapshot" }), false);
  assert.equal(isToolFailure(null), true);
});

test("failed Bridge actions are preserved in the final execution audit", () => {
  const task = {};
  recordToolFailure(task, "type_browser_control", "INPUT_READBACK_MISMATCH");
  const answer = appendToolAudit("Текстовый ответ агента.", task);
  assert.match(answer, /Проверка исполнения по ответам Bridge/);
  assert.match(answer, /type_browser_control: INPUT_READBACK_MISMATCH/);
  assert.match(answer, /не подтверждает последующее состояние интерфейса/);
});

test("successful tasks do not receive a failure audit", () => {
  const task = { toolFailures: [] };
  assert.equal(appendToolAudit("Готово.", task), "Готово.");
  assert.equal(finalizeTaskAnswer("Готово.", { calls: 1, requiresExecution: true, toolFailures: [] }), "Готово.");
});
