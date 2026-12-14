# CosmosAssistant — полный проект

Единый репозиторий Windows-версии CosmosAssistant и её интеграционных компонентов.

## Состав проекта

- `windows-bridge/` — локальный Windows Bridge, HTTP API, веб-интерфейс и инструменты для ПК/Edge/Office.
- `cosmos-mastra-bridge-integration/` — CLI-агент Mastra, который получает каталог инструментов Bridge и выполняет многошаговые задачи.
- `gpt2giga-proxy/` — конфигурация и закреплённая версия внешнего Python-пакета GigaChat Proxy.
- `cosmos-mastra-slice/` — preflight-проверки среды и цепочки поставки npm-пакетов.
- `docs/` — архитектура, интерфейсные требования, план подключения и критерии приёмки.
- Android-каркас находится в `app/`; он сохранён в том же репозитории. Текущая интеграционная работа ориентирована на Windows.

## Архитектура

1. Windows Bridge: `127.0.0.1:47821` — локальные инструменты, браузер и UI.
2. GigaChat Proxy: `127.0.0.1:8090` — локальный OpenAI-compatible адаптер `gpt2giga==0.3.2`.
3. Mastra Agent — планирование и вызов Bridge tools через GigaChat Proxy.

UI сейчас обслуживается Windows Bridge. Mastra CLI уже выделен в репозитории, но HTTP API для подключения интерфейса ещё не реализован. Поэтому единый маршрут UI → Mastra → Proxy → Bridge пока не считается завершённым.

Подробности: [Архитектура](docs/COSMOS_FULL_STACK_ARCHITECTURE.md), [UI и подключение](docs/COSMOS_UI_AND_CONNECTION_ROADMAP.md), [критерии приёмки](docs/COSMOS_ACCEPTANCE_TESTS.md).

## Подготовка

Проверить Node.js/npm/Python и цепочку поставки:

```powershell
cd cosmos-mastra-slice
.\scripts\check-environment.ps1
npm run supply-chain:preflight
```

Не устанавливать npm-пакеты до проверки registry metadata/provenance. После одобрения выполнить установку с отключёнными lifecycle scripts и проверить подписи.

## Запуск (текущая схема)

Запускать компоненты в отдельных окнах PowerShell.

```powershell
# 1. Windows Bridge + веб-интерфейс
cd 'D:\Ai проекты\CosmosAssistant\windows-bridge'
node --use-system-ca server.js

# 2. GigaChat Proxy
cd 'D:\Ai проекты\CosmosAssistant\gpt2giga-proxy'
..\.venv-gpt2giga\Scripts\gpt2giga.exe

# 3. Mastra CLI
cd 'D:\Ai проекты\CosmosAssistant\cosmos-mastra-bridge-integration'
npm run start
```

Перед запуском локально скопировать:
- `gpt2giga-proxy/.env.example` → `gpt2giga-proxy/.env`
- `cosmos-mastra-bridge-integration/.env.example` → `cosmos-mastra-bridge-integration/.env`

Заполнить секреты и не отправлять их в чат/GitHub. Установку зависимостей Mastra выполнять только после прохождения preflight.

Открыть UI: http://127.0.0.1:47821

## Безопасность

- Не добавлять API keys, GigaChat credentials, Bridge bearer token, browser profile, cookies, локальные базы и резервные копии в Git.
- Использовать только loopback binding для локальных сервисов.
- Записи/отправки/публикации и другие значимые действия должны требовать явного подтверждения.
- Не выполнять автоматический повтор неизвестных операций записи.
- Секреты из ранее переданных токенов необходимо ротировать.

## Статус

Ветка `integration/cosmos-full-stack` — отдельная интеграционная основа, собранная поверх `feature/xlsx-create-tool`. Она не изменяет `main` или `cosmos-pc-bridge`. Runtime-проверка на ПК ещё не выполнена. Дальнейшие изменения ведём отдельными feature-ветками и проверяем до переноса в рабочую ветку.
