# CosmosAssistant — архитектура полного проекта

## Компоненты и границы ответственности

### 1. Windows Bridge — `windows-bridge/`

- Node.js HTTP-сервер на `127.0.0.1:47821`.
- Отдаёт веб-интерфейс Cosmos.
- Проверяет локальный bearer token.
- Публикует каталог доступных инструментов ПК, Edge, файлов и Office.
- Самостоятельно проверяет разрешения и допустимые пути; модель не должна обходить проверки Bridge.

### 2. GigaChat Proxy — `gpt2giga-proxy/`

- Внешний Python package: `gpt2giga==0.3.2`.
- Локальный endpoint: `http://127.0.0.1:8090/v1`.
- Используется как OpenAI-compatible транспорт к GigaChat.
- В репозитории есть точная версия зависимости и пример конфигурации, но нет исходного кода стороннего пакета.
- API key прокси и GigaChat credentials хранятся только в локальном `.env`.

### 3. Mastra — `cosmos-mastra-bridge-integration/`

- Получает каталог инструментов из `GET /api/agent/tools`.
- Создаёт Mastra tools динамически из JSON Schema Bridge.
- Вызывает Bridge через локальный HTTP API.
- Запрашивает подтверждение для действий из списка риска.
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
Mastra Agent (CLI today; HTTP adapter planned)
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

## Локальные настройки

Секреты и runtime-данные должны оставаться вне Git:

- `.env`, `.env.*` (кроме разрешённых example-файлов)
- `.venv*/`, `node_modules/`
- `workspace/cosmos-agent-history.json`
- `workspace/cosmos-agent-debug.jsonl`
- `mastra-runtime.db*`
- Bridge token и локальный browser profile

## Текущее ограничение

Существующая веб-страница в `windows-bridge/index.html` пока использует API Bridge. Mastra работает отдельным CLI-процессом. Единый маршрут «UI → Mastra → GigaChat Proxy → Bridge tools» ещё нужно реализовать и протестировать. Не считать текущую CLI-интеграцию подключённой к интерфейсу.
