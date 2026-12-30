const ACTION_VERB = /(?:^|[\s,;:])(?:найди|открой|прочитай|проверь|покажи|введи|нажми|выгрузи|запусти|создай|сохрани|удали|отправь|опубликуй|скачай|загрузи|сгенерируй|переключи|посмотри|получи|кликни|выполни|поищи|сделай\s+(?:поиск|запрос|скриншот)|find|open|read|check|show|enter|click|search|launch|create|save|delete|send|publish|download|upload|generate|switch)(?=$|[\s,;:.!?])/i;
const ACTION_TARGET = /браузер|edge|вкладк|страниц|сайт|интернет|веб|поиск|файл|папк|документ|исходн|репозитор|github|компьютер|(?:^|[\s,;:])пк(?:$|[\s,;:.!?])|windows|bridge|интерфейс|окно|элемент|изображ|картин|фото|ваканс|резюме|работодател|товар|цен|заказ|загрузк|telegram|вк|вконтакт|vk|проект|excel|таблиц|ссылк|приложен|программ/i;
const DELEGATED_ACTION = /(?:нужно|надо|помоги|можешь|сможешь|прошу|пожалуйста|давай|можно)\s+(?:мне\s+)?(?:найти|открыть|прочитать|проверить|показать|ввести|нажать|выгрузить|запустить|создать|сохранить|удалить|отправить|опубликовать|скачать|загрузить|сгенерировать|переключить|посмотреть|получить|выполнить|поискать|find|open|read|check|show|search|create|generate)(?=$|[\s,;:.!?])/i;

export function requiresToolExecution(prompt) {
  const value = String(prompt || "").trim();
  if (!value || !ACTION_TARGET.test(value)) return false;
  // "Как открыть ВК?" asks for instructions, not permission to operate the PC.
  if (/^(?:как|почему|зачем|что такое|объясни|расскажи)\s/i.test(value) && !DELEGATED_ACTION.test(value)) return false;
  return ACTION_VERB.test(value) || DELEGATED_ACTION.test(value);
}

export function isToolFailure(result) {
  if (!result || typeof result !== "object") return true;
  const statuses = [result.status, result.code].map(value => String(value || "").toUpperCase());
  if (result.confirmationRequired === true || statuses.some(status => ["AWAITING_CONFIRMATION", "CONFIRMATION_REQUIRED"].includes(status))) return false;
  return result.ok === false || result.success === false || Boolean(result.error) ||
    (result.dispatchAttempted === true && result.verified !== true) ||
    (result.actionSent === true && result.verified !== true);
}

export function recordToolFailure(task, tool, code, details = {}) {
  if (!task || typeof task !== "object") return;
  if (!Array.isArray(task.toolFailures)) task.toolFailures = [];
  const message = String(details?.message || details?.error || "").trim().slice(0, 1200);
  task.toolFailures.push({
    tool: String(tool || "unknown_tool"),
    code: String(code || "TOOL_ERROR"),
    ...(message ? { message } : {})
  });
}

function failureSummary(task) {
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  return failures.map(item => {
    const code = String(item.code || "TOOL_ERROR");
    const detail = String(item.message || "").trim();
    return "- " + String(item.tool || "unknown_tool") + ": " + code + (detail ? " — " + detail : "");
  }).join("\n");
}

export function appendToolAudit(answer, task) {
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (!failures.length) return String(answer || "");
  return String(answer || "") + "\n\nПроверка исполнения по ответам Bridge:\n" + failureSummary(task) +
    "\nЭто журнал неуспешных попыток; он не подтверждает последующее состояние интерфейса.";
}

function searchContainerState(snapshot, containerRuntimeId, query) {
  if (!snapshot || snapshot.foregroundWindow !== true) return { ok: false, code: "SEARCH_WINDOW_NOT_FOREGROUND" };
  const pid = Number(snapshot.windowPid);
  const hwnd = String(snapshot.windowHwnd || "");
  if (!Number.isInteger(pid) || pid <= 0) return { ok: false, code: "SEARCH_WINDOW_PID_MISSING" };
  if (!hwnd || String(snapshot.foregroundHwnd || "") !== hwnd || Number(snapshot.foregroundPid) !== pid) return { ok: false, code: "SEARCH_WINDOW_NOT_FOREGROUND" };
  const controls = Array.isArray(snapshot.controls) ? snapshot.controls : [];
  const container = controls.find(item => String(item.runtimeId || "") === String(containerRuntimeId || ""));
  if (!container || container.controlType === "ControlType.Document" || !Array.isArray(container.bounds) || container.bounds.length !== 4) {
    return { ok: false, code: "SEARCH_CONTAINER_NOT_FOUND" };
  }
  const queryValue = String(query || "").trim();
  const hasQuery = controls.some(item =>
    item.controlType === "ControlType.Edit" && String(item.value || "").trim() === queryValue
  );
  if (!queryValue || !hasQuery) return { ok: false, code: "SEARCH_QUERY_NOT_CONFIRMED" };
  const [left, top, width, height] = container.bounds.map(Number);
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return { ok: false, code: "SEARCH_CONTAINER_BOUNDS_INVALID" };
  }
  const right = left + width, bottom = top + height;
  const items = controls.filter(item => {
    if (String(item.runtimeId || "") === String(containerRuntimeId) || item.offscreen === true || !Array.isArray(item.bounds) || item.bounds.length !== 4) return false;
    const [x, y, w, h] = item.bounds.map(Number);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return false;
    return x >= left && y >= top && x + w <= right + 2 && y + h <= bottom + 2 &&
      (String(item.name || "").trim() || String(item.value || "").trim());
  }).map(item => ({
    runtimeId: String(item.runtimeId || ""),
    controlType: String(item.controlType || ""),
    automationId: String(item.automationId || ""),
    name: String(item.name || "").trim().slice(0, 250),
    value: String(item.value || "").trim().slice(0, 500)
  })).sort((a, b) => (a.runtimeId + a.name).localeCompare(b.runtimeId + b.name));
  return { ok: true, pid, hwnd, windowTitle: String(snapshot.windowTitle || ""), count: items.length, items, signature: JSON.stringify(items) };
}

export function compareBrowserSearchSnapshots(before, after, containerRuntimeId, query) {
  const oldState = searchContainerState(before, containerRuntimeId, query);
  if (!oldState.ok) return { verified: false, code: "SEARCH_BASELINE_" + oldState.code, beforeCount: oldState.count || 0, afterCount: 0 };
  const newState = searchContainerState(after, containerRuntimeId, query);
  if (!newState.ok) return { verified: false, code: newState.code, beforeCount: oldState.count, afterCount: newState.count || 0 };
  if (oldState.pid !== newState.pid || oldState.hwnd !== newState.hwnd) return { verified: false, code: "SEARCH_WINDOW_CHANGED", beforeCount: oldState.count, afterCount: newState.count };
  if (newState.count === 0) return { verified: false, code: "SEARCH_RESULTS_EMPTY", beforeCount: oldState.count, afterCount: 0 };
  if (oldState.signature === newState.signature) return { verified: false, code: "SEARCH_RESULTS_UNCHANGED", beforeCount: oldState.count, afterCount: newState.count };
  return {
    verified: true,
    code: "SEARCH_RESULTS_CHANGED",
    verification: "target_container_changed",
    query: String(query || ""),
    beforeCount: oldState.count,
    afterCount: newState.count,
    results: newState.items.slice(0, 30)
  };
}

export function finalizeTaskAnswer(answer, task) {
  const text = String(answer || "");
  if (task?.requiresExecution && Number(task.calls || 0) === 0) {
    return "Не выполнено. Для этого запроса требовалось действие с использованием инструментов, но агент не вызвал ни одного инструмента. Текстовый ответ модели не является подтверждением выполнения. Нужна повторная попытка после исправления маршрутизации инструментов.";
  }
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (task?.requiresExecution && failures.length) {
    return "В ходе выполнения зарегистрированы ошибки инструментов; результат задачи нельзя считать успешно выполненным.\n\nДиагностика:\n" +
      failureSummary(task) + "\n\nТекстовый ответ модели не заменяет проверку результата.";
  }
  return appendToolAudit(text, task);
}
