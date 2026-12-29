const ACTION_VERB = /(?:^|[\s,;:])(?:найди|открой|прочитай|проверь|покажи|введи|нажми|выгрузи|запусти|создай|сохрани|удали|отправь|опубликуй|скачай|загрузи|сгенерируй|переключи|посмотри|получи|кликни|выполни|поищи|сделай\s+(?:поиск|запрос|скриншот)|find|open|read|check|show|enter|click|search|launch|create|save|delete|send|publish|download|upload|generate|switch)(?=$|[\s,;:.!?])/i;
const ACTION_TARGET = /браузер|edge|вкладк|страниц|сайт|интернет|веб|поиск|файл|папк|документ|исходн|репозитор|github|компьютер|(?:^|[\s,;:])пк(?:$|[\s,;:.!?])|windows|bridge|интерфейс|окно|элемент|изображ|картин|фото|ваканс|резюме|работодател|товар|цен|заказ|загрузк|telegram|vk|проект|excel|таблиц|ссылк|приложен|программ/i;
const DELEGATED_ACTION = /(?:нужно|надо|помоги|можешь|сможешь|прошу|пожалуйста|давай|можно)\s+(?:мне\s+)?(?:найти|открыть|прочитать|проверить|показать|ввести|нажать|выгрузить|запустить|создать|сохранить|удалить|отправить|опубликовать|скачать|загрузить|сгенерировать|переключить|посмотреть|получить|выполнить|поискать|find|open|read|check|show|search|create|generate)(?=$|[\s,;:.!?])/i;

export function requiresToolExecution(prompt) {
  const value = String(prompt || "").trim();
  if (!value || !ACTION_TARGET.test(value)) return false;
  if (/^(?:как|почему|зачем|что такое|объясни|расскажи)\s/i.test(value) && !ACTION_VERB.test(value)) return false;
  return ACTION_VERB.test(value) || DELEGATED_ACTION.test(value);
}

export function isToolFailure(result) {
  return Boolean(!result || typeof result !== "object" || (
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

function failureSummary(task) {
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  return failures.map(item => "- " + String(item.tool || "unknown_tool") + ": " +
    String(item.code || "TOOL_ERROR") + " — Bridge не подтвердил выполнение операции.").join("\n");
}

export function appendToolAudit(answer, task) {
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (!failures.length) return String(answer || "");
  return String(answer || "") + "\n\nПроверка исполнения по ответам Bridge:\n" + failureSummary(task) +
    "\nЭто журнал неуспешных попыток; он не подтверждает последующее состояние интерфейса.";
}

export function finalizeTaskAnswer(answer, task) {
  const text = String(answer || "");
  if (task?.requiresExecution && Number(task.calls || 0) === 0) {
    return "Не выполнено. Для этого запроса требовалось действие с использованием инструментов, но агент не вызвал ни одного инструмента. Текстовый ответ модели не является подтверждением выполнения. Нужна повторная попытка после исправления маршрутизации инструментов.";
  }
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (task?.requiresExecution && failures.length) {
    return "Действие не подтверждено. Во время выполнения инструменты сообщили об ошибках, поэтому результат нельзя считать выполненным.\n\nПричины:\n" +
      failureSummary(task) + "\n\nТекстовый ответ модели не используется как доказательство успешного выполнения.";
  }
  return appendToolAudit(text, task);
}
