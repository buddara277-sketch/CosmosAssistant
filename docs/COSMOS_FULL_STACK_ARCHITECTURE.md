# CosmosAssistant — архитектура полного проекта

Версии компонентов: Windows Bridge 0.7.13; Mastra HTTP API 0.1.2; Node.js 22.12+.\n\n## Компоненты и границы ответственности

### 1. Windows Bridge — `windows-bridge/`

- Node.js HTTP-сервер на `127.0.0.1:47821`.
- Отдаёт веб-интерфейс Cosmos.
- Проверяет локальный bearer token.
- Публикует каталог доступных инструментов ПК, Edge, файлов и Office.
- Самостоятельно проверяет разрешения и допустимые пути; модель не должна обходить проверки Bridge.
- Рискованные действия выполняются только через Bridge-owned confirmation store; прямые `_confirmed`-инструменты отсутствуют. ID одноразовый, привязан к точным аргументам и истекает через 3 минуты.
- Клики по умолчанию требуют подтверждения, кроме явного read-only allowlist; Enter в форме/редакторе требует подтверждения при наличии связанных кнопок действия.

### 2. GigaChat Proxy — `gpt2giga-proxy/`

- Внешний Python package: `gpt2giga==0.3.3a1` (prerelease).
- Локальный endpoint: `http://127.0.0.1:8090/v1`.
- Используется как OpenAI-compatible транспорт к GigaChat.
- В репозитории есть точная версия зависимости и пример конфигурации, но нет исходного кода стороннего пакета.
- API key прокси и GigaChat credentials хранятся только в локальном `.env`.

### 3. Mastra — `cosmos-mastra-bridge-integration/`

- Получает каталог инструментов из `GET /api/agent/tools`.
- Предоставляет HTTP API на `127.0.0.1:8091` для UI: `/api/chat`, `/api/approval`, `/api/history`, `/api/journal`, `/api/config` и `/health`.
- Создаёт Mastra tools динамически из JSON Schema Bridge.
- Вызывает Bridge через локальный HTTP API.
- Подтверждение UI — только интерфейсный этап; Bridge хранит ожидающую операцию, SHA-256 fingerprint (tool + args), случайный одноразовый confirmationId и TTL 3 минуты. Mastra может исполнить только ID, выданный Bridge, после явного одобрения пользователя.
- Ограничивает число шагов/вызовов и блокирует повторные идентичные действия.
- История диалога хранится в `workspace/cosmos-agent-history.json`.
- При включённой отладке отдельные события пишутся в `workspace/cosmos-agent-debug.jsonl`; команды CLI: `/debug on`, `/debug off`.
- Runtime DB, история и debug-журнал исключены из Git.

## Текущая топология

```text
Browser UI (served by Bridge)
        |
        v
Windows Bridge :47821  <---- Mastra tools / REST calls
        ^
        |
Mastra Agent + HTTP API :8091
        |
        v
GigaChat Proxy :8090
        |
        v
GigaChat cloud API
```

## Целевая схема подключения

1. UI отправляет пользовательское сообщение в Mastra API, а не вызывает модель напрямую через Bridge.
2. Mastra управляет состоянием задачи, контекстом, вызовами инструментов и approval.
3. Mastra вызывает Bridge только по локальному адресу и с токеном из локального файла.
4. Bridge остаётся отдельной границей безопасности для операций на ПК.
5. Ответ Mastra возвращается UI в чистом пользовательском виде; отладочные события передаются отдельным каналом и не добавляются в историю чата.
6. При недоступности компонентов UI показывает понятный статус и не переключается молча на другой маршрут.
7. Legacy `/api/assistant/chat` остаётся отдельным fallback-путём; он не имеет доступа к Bridge confirmation execution и не может обходить пользовательское одобрение.

## Локальные настройки

Секреты и runtime-данные должны оставаться вне Git:

- `.env`, `.env.*` (кроме разрешённых example-файлов)
- `.venv*/`, `node_modules/`
- `workspace/cosmos-agent-history.json`
- `workspace/cosmos-agent-debug.jsonl`
- `mastra-runtime.db*`
- Bridge token и локальный browser profile

## Текущее ограничение

Диалог веб-страницы подключён к Mastra HTTP API. Поиск документов/папок, открытие локальных файлов и GitHub Monitor пока остаются прямыми вызовами Bridge. Полная runtime-проверка всей цепочки на Windows ещё не выполнена.
