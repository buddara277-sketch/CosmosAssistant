const ACTION_VERB = /(?:^|[^\\p{L}])(?:найди|найти|открой|открыть|прочитай|прочитать|проверь|проверить|покажи|показать|введи|ввести|нажми|нажать|выгрузи|выгрузить|запусти|запустить|создай|создать|сохрани|сохранить|удали|удалить|отправь|отправить|опубликуй|опубликовать|скачай|скачать|загрузи|загрузить|сгенерируй|сгенерировать|переключи|переключить|посмотри|посмотреть|получи|получить|кликни|выполни|выполнить|поищи|поискать|find|open|read|check|show|enter|click|search|launch|create|save|delete|send|publish|download|upload|generate|switch)(?=$|[^\\p{L}])/iu;
const ACTION_TARGET = /(?:браузер|edge|вкладк|страниц|сайт|интернет|веб|поиск|файл|папк|документ|исходн|код|репозитор|github|компьютер|\\bпк\\b|windows|bridge|интерфейс|окно|элемент|изображ|картин|фото|ваканс|резюме|работодател|товар|цен|заказ|загрузк|telegram|vk|проект)/iu;

export function requiresToolExecution(prompt) {
  const value = String(prompt || "").trim();
  if (!value) return false;
  const directAction = ACTION_VERB.test(value);
  const delegatedAction = /(?:нужно|надо|помоги|можешь|сможешь|прошу|пожалуйста)\\s+(?:мне\\s+)?(?:найти|открыть|прочитать|проверить|показать|ввести|нажать|выгрузить|запустить|создать|сохранить|удалить|отправить|опубликовать|скачать|загрузить|сгенерировать|переключить|посмотреть|получить|выполнить|поискать|find|open|read|check|show|search|create|generate)(?=$|[^\\p{L}])/iu.test(value);
  return ACTION_TARGET.test(value) && (directAction || delegatedAction);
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
    String(item.code || "TOOL_ERROR") + " — Bridge не подтвердил выполнение операции.").join("\\n");
}

export function appendToolAudit(answer, task) {
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (!failures.length) return String(answer || "");
  return String(answer || "") + "\\n\\nПроверка исполнения по ответам Bridge:\\n" + failureSummary(task) +
    "\\nЭто журнал неуспешных попыток; он не подтверждает последующее состояние интерфейса.";
}

export function finalizeTaskAnswer(answer, task) {
  const text = String(answer || "");
  if (task?.requiresExecution && Number(task.calls || 0) === 0) {
    return "Не выполнено. Для этого запроса требовалось действие с использованием инструментов, но агент не вызвал ни одного инструмента. Текстовый ответ модели не является подтверждением выполнения. Нужна повторная попытка после исправления маршрутизации инструментов.";
  }
  const failures = Array.isArray(task?.toolFailures) ? task.toolFailures : [];
  if (task?.requiresExecution && failures.length) {
    return "Действие не подтверждено. Во время выполнения инструменты сообщили об ошибках, поэтому результат нельзя считать выполненным.\\n\\nПричины:\\n" +
      failureSummary(task) + "\\n\\nТекстовый ответ модели не используется как доказательство успешного выполнения.";
  }
  return appendToolAudit(text, task);
}
