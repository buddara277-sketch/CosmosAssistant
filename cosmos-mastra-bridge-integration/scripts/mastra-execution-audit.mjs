export function isToolFailure(result) {
  return Boolean(result && typeof result === "object" && (
    result.ok === false || result.success === false || Boolean(result.error) ||
    result.verified === false ||
    (result.dispatchAttempted === true && result.verified !== true)
  ));
}

export function recordToolFailure(task, tool, code) {
  if (!task || typeof task !== "object") return;
  if (!Array.isArray(task.toolFailures)) task.toolFailures = [];
  task.toolFailures.push({ tool: String(tool || "unknown_tool"), code: String(code || "TOOL_ERROR") });
}

export function appendToolAudit(answer, task) {
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (!failures.length) return String(answer || "");
  const entries = failures.map(item => "- " + String(item.tool || "unknown_tool") + ": " +
    String(item.code || "TOOL_ERROR") + " — Bridge не подтвердил выполнение операции.");
  return String(answer || "") + "\n\nПроверка исполнения по ответам Bridge:\n" + entries.join("\n") +
    "\nЭто журнал неуспешных попыток; он не подтверждает последующее состояние интерфейса.";
}
