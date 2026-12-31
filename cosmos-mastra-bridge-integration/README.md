# Cosmos Mastra–Bridge integration

HTTP API Mastra для веб-интерфейса Cosmos Agent и отдельный CLI для диагностики.

## Схема

- Windows Bridge: `http://127.0.0.1:47821`
- GigaChat Proxy: `http://127.0.0.1:8090/v1`
- Mastra HTTP API: `http://127.0.0.1:8091`
- Диалог и подтверждения UI идут через Mastra; поиск документов/папок, открытие файлов и GitHub Monitor пока остаются прямыми вызовами Bridge.
- Mastra использует bearer token из `%USERPROFILE%\.cosmos-pc-bridge\access-token`.

## Установка и запуск

1. Скопируйте `.env.example` в `.env` и заполните локальный API key прокси.
2. Перед установкой зависимостей пройдите проверки из `../cosmos-mastra-slice`.
3. После одобрения версий выполните `npm install --ignore-scripts`, затем `npm audit signatures` и `npm audit`.
4. Выполните `npm run check`.
5. Запустите Bridge и GigaChat Proxy, затем из этой папки выполните `npm run start`.

HTTP API слушает `127.0.0.1:8091`; интерфейс Bridge — `http://127.0.0.1:47821`. Для CLI-диагностики: `npm run cli`.

## HTTP API

- `GET /health` — Mastra, Bridge и Proxy.
- `GET /api/config`, `POST /api/config` — ID модели, без передачи API-ключа браузеру.
- `GET /api/models` — модели через Proxy.
- `GET /api/history?conversationId=...` — история.
- `POST /api/chat` — `{ "conversationId": "...", "message": "..." }`.
- `POST /api/approval` — `{ "approvalId": "...", "approved": true|false }`.
- `GET /api/journal?limit=100` — события.
- `POST /api/debug` — `{ "enabled": true|false }`.

Все маршруты требуют bearer token Bridge. CORS разрешён только UI с loopback-порта Bridge. Рискованные операции возвращают approval; инструмент не выполняется до подтверждения.

## Данные и секреты

- История: `workspace/cosmos-agent-history.json` — только user/assistant сообщения.
- Журнал: `workspace/cosmos-agent-journal.jsonl`.
- Отладка: `workspace/cosmos-agent-debug.jsonl` при включённом debug.
- Runtime DB Mastra: `mastra-runtime.db`.

История и журналы не включаются в Git. API-ключ Proxy не передаётся в браузер; секреты и авторизационные значения редактируются в событиях.


## Continuous desktop vision feed

Mastra maintains an authenticated Server-Sent Events (SSE) subscription to the Windows Bridge `/api/vision/stream` endpoint. The feed keeps the newest changed JPEG frame in memory and reconnects after stream interruption. `wait_for_desktop_change` waits for a frame sequence newer than the caller's last sequence; `inspect_desktop_screen` analyzes the latest fresh frame through GigaChat Vision. This is continuous local observation with on-demand model analysis, not full-duplex video injection into a running model response. The feed is read-only; mouse and keyboard actions remain separate Bridge tools and must be verified with a fresh frame.
