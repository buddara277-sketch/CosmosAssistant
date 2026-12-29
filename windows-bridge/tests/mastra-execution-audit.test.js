import test from "node:test";
import assert from "node:assert/strict";
import { appendToolAudit, isToolFailure, recordToolFailure } from "../../cosmos-mastra-bridge-integration/scripts/mastra-execution-audit.mjs";

test("unverified dispatch is classified as a failure", () => {
  assert.equal(isToolFailure({ ok: false, code: "ACTION_SENT_UNVERIFIED", dispatchAttempted: true, verified: false }), true);
  assert.equal(isToolFailure({ ok: true, dispatchAttempted: true, verified: false }), true);
  assert.equal(isToolFailure({ ok: true, verified: true, value: "test" }), false);
  assert.equal(isToolFailure({ ok: true, result: "read-only snapshot" }), false);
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
});
