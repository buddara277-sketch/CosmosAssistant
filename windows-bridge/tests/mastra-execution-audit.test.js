import test from "node:test";
import assert from "node:assert/strict";
import {
  appendToolAudit,
  compareBrowserSearchSnapshots,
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
  assert.equal(requiresToolExecution("Можешь открыть ВК?"), true);
});

test("informational and writing-only prompts do not require execution tools", () => {
  assert.equal(requiresToolExecution("Как устроен поиск элементов через UI Automation?"), false);
  assert.equal(requiresToolExecution("Как открыть ВК?"), false);
  assert.equal(requiresToolExecution("Объясни, почему Edge не показывает поле ввода."), false);
  assert.equal(requiresToolExecution("Напиши короткое поздравление."), false);
});

test("browser search is verified only when the same foreground result container changes", () => {
  const snapshot = (rowName, query = "кино") => ({
    foregroundWindow: true,
    windowPid: 10692,
    windowHwnd: "0x100",
    foregroundHwnd: "0x100",
    foregroundPid: 10692,
    windowTitle: "Edge",
    controls: [
      { runtimeId: "field", controlType: "ControlType.Edit", value: query, bounds: [10, 10, 300, 30] },
      { runtimeId: "results", controlType: "ControlType.Group", name: "Результаты", bounds: [100, 100, 500, 400] },
      { runtimeId: "row-1", controlType: "ControlType.ListItem", name: rowName, value: "", bounds: [120, 120, 300, 35] }
    ]
  });
  const verified = compareBrowserSearchSnapshots(snapshot("Старый результат"), snapshot("Новый результат"), "results", "кино");
  assert.equal(verified.verified, true);
  assert.equal(verified.code, "SEARCH_RESULTS_CHANGED");
  assert.equal(verified.beforeCount, 1);
  assert.equal(verified.afterCount, 1);
  const unchanged = compareBrowserSearchSnapshots(snapshot("Тот же результат"), snapshot("Тот же результат"), "results", "кино");
  assert.equal(unchanged.verified, false);
  assert.equal(unchanged.code, "SEARCH_RESULTS_UNCHANGED");
  const missingQuery = compareBrowserSearchSnapshots(snapshot("Старый"), snapshot("Новый", "другое"), "results", "кино");
  assert.equal(missingQuery.verified, false);
  assert.equal(missingQuery.code, "SEARCH_QUERY_NOT_CONFIRMED");
  const otherWindow = snapshot("Другой результат"); otherWindow.windowHwnd = "0x200"; otherWindow.foregroundHwnd = "0x200";
  const wrongWindow = compareBrowserSearchSnapshots(snapshot("Старый результат"), otherWindow, "results", "кино");
  assert.equal(wrongWindow.verified, false);
  assert.equal(wrongWindow.code, "SEARCH_WINDOW_CHANGED");
  const broadContainer = snapshot("Старый результат"); broadContainer.controls[1].controlType = "ControlType.Document";
  const broad = compareBrowserSearchSnapshots(broadContainer, snapshot("Новый результат"), "results", "кино");
  assert.equal(broad.verified, false);
  assert.equal(broad.code, "SEARCH_BASELINE_SEARCH_CONTAINER_NOT_FOUND");
});

test("an actionable task with zero tool calls cannot return the model's success claim", () => {
  const answer = finalizeTaskAnswer("Готово, окно найдено.", { calls: 0, requiresExecution: true });
  assert.match(answer, /^Не выполнено\./);
  assert.doesNotMatch(answer, /Готово, окно найдено/);
});

test("an actionable task with tool failures cannot return an unqualified success claim", () => {
  const task = { calls: 2, requiresExecution: true };
  recordToolFailure(task, "type_browser_control", "INPUT_READBACK_MISMATCH", { message: "Поле не вернуло введённое значение." });
  const answer = finalizeTaskAnswer("Поиск выполнен успешно.", task);
  assert.match(answer, /^В ходе выполнения зарегистрированы ошибки инструментов/);
  assert.match(answer, /INPUT_READBACK_MISMATCH/);
  assert.match(answer, /Поле не вернуло введённое значение/);
  assert.doesNotMatch(answer, /Поиск выполнен успешно/);
});

test("unverified dispatch is classified as a failure", () => {
  assert.equal(isToolFailure({ ok: false, code: "ACTION_SENT_UNVERIFIED", dispatchAttempted: true, verified: false }), true);
  assert.equal(isToolFailure({ ok: true, dispatchAttempted: true, verified: false }), true);
  assert.equal(isToolFailure({ ok: true, verified: true, value: "test" }), false);
  assert.equal(isToolFailure({ ok: true, verified: false, result: "read-only snapshot" }), false);
  assert.equal(isToolFailure({ ok: true, confirmationRequired: true, status: "awaiting_confirmation" }), false);
  assert.equal(isToolFailure({ status: "AWAITING_CONFIRMATION", ok: false }), false);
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
  assert.doesNotMatch(answer, /Bridge не подтвердил выполнение операции/);
});

test("successful tasks do not receive a failure audit", () => {
  const task = { toolFailures: [] };
  assert.equal(appendToolAudit("Готово.", task), "Готово.");
  assert.equal(finalizeTaskAnswer("Готово.", { calls: 1, requiresExecution: true, toolFailures: [] }), "Готово.");
});
