# CosmosAssistant — полный проект

Единый репозиторий Windows-версии CosmosAssistant и её интеграционных компонентов.

## Состав проекта

- `windows-bridge/` — локальный Windows Bridge, HTTP API, веб-интерфейс и инструменты для ПК/Edge/Office.
- `cosmos-mastra-bridge-integration/` — агент Mastra, который получает каталог инструментов Bridge и выполняет многошаговые задачи.
- `cosmos-mastra-slice/` — preflight-проверки среды и цепочки поставки npm-пакетов.
- `docs/` — архитектура, интерфейсные требования, план подключения и критерии приёмки.
- Android-каркас находится в `app/`; он сохраняется в репозитории, но текущая интеграционная работа ориентирована на Windows.

## Архитектура запуска

1. Windows Bridge: `127.0.0.1:47821` — локальные инструменты, браузер и UI.
2. GigaChat Proxy: `127.0.0.1:8090` — локальный OpenAI-compatible адаптер `gpt2giga==0.3.2`.
3. Mastra Agent — планирование и вызов Bridge tools через GigaChat Proxy.

UI сейчас обслуживается Windows Bridge. Текущая версия Mastra запускается отдельным CLI-процессом; подключение UI к HTTP API Mastra отмечено как следующий интеграционный этап и не считается завершённым.

Подробности: [Архитектура](docs/COSMOS_FULL_STACK_ARCHITECTURE.md), [UI и подключение](docs/COSMOS_UI_AND_CONNECTION_ROADMAP.md).

## Запуск (текущая схема)

В отдельных окнах PowerShell:

```powershell
# 1. Windows Bridge
cd 'D:\Ai проекты\ВЕБ Ассистент\CosmosAssistant-cosmos-pc-bridge\windows-bridge'
node --use-system-ca server.js

# 2. GigaChat Proxy
cd 'D:\Ai проекты\ВЕБ Ассистент\cosmos-mastra-slice'
.\.venv-gpt2giga\Scripts\gpt2giga.exe

# 3. Mastra Agent
cd 'D:\Ai проекты\ВЕБ Ассистент\cosmos-mastra-slice'
node --env-file=.env .\cosmos-mastra-bridge-integration\scripts\bridge-agent.mjs
```

Открыть UI: http://127.0.0.1:47821

## Безопасность

- Не добавлять `.env`, API keys, GigaChat credentials, Bridge bearer token, browser profile, cookies, локальные базы и резервные копии в Git.
- Использовать только loopback binding для локальных сервисов.
- Записи/отправки/публикации и другие значимые действия должны требовать явного подтверждения.
- Не выполнять автоматический повтор неизвестных операций записи.
- Секреты из ранее опубликованных/переданных токенов необходимо ротировать.

## Статус

Это интеграционная базовая ветка. Она объединяет исходники и документацию, но не означает, что все компоненты уже сведены в единый процесс или что runtime-проверки выполнены. Все дальнейшие изменения выполняются в feature-ветках и проверяются до переноса в рабочую ветку.
