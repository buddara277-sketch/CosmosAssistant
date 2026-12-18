# CosmosAssistant — полный проект

Единый репозиторий Windows-версии CosmosAssistant и её интеграционных компонентов.

## Состав проекта

- `windows-bridge/` — локальный Windows Bridge, HTTP API, веб-интерфейс и инструменты для ПК/Edge/Office.
- `cosmos-mastra-bridge-integration/` — Mastra HTTP API и отдельный CLI для диагностики.
- `gpt2giga-proxy/` — конфигурация и закреплённая версия внешнего Python-пакета GigaChat Proxy.
- `cosmos-mastra-slice/` — preflight-проверки среды и цепочки поставки npm-пакетов.
- `docs/` — архитектура, интерфейсные требования, план подключения, критерии приёмки и [матрица возможностей GigaChat v2](docs/GIGACHAT_V2_CAPABILITIES.md).
- Android-каркас находится в `app/`; он сохранён в том же репозитории. Текущая интеграционная работа ориентирована на Windows.

## Архитектура

1. Windows Bridge: `127.0.0.1:47821` — локальные инструменты, браузер и UI.
2. GigaChat Proxy: `127.0.0.1:8090` — локальный адаптер `gpt2giga==0.3.3a1`: `/v1` остаётся основным совместимым каналом, а `/v2` используется для нативных операций GigaChat.
3. Mastra HTTP API: `127.0.0.1:8091` — диалог, планирование, вызов инструментов и approval.
4. Веб-интерфейс отправляет сообщения в Mastra. Mastra обращается к Proxy для генерации и к Bridge для локальных инструментов.

Поиск документов/папок, открытие локальных файлов и GitHub Monitor пока остаются прямыми вызовами Bridge; полный перевод этих функций на единый Mastra маршрут ещё не выполнен.

Подробности: [Архитектура](docs/COSMOS_FULL_STACK_ARCHITECTURE.md), [UI и подключение](docs/COSMOS_UI_AND_CONNECTION_ROADMAP.md), [критерии приёмки](docs/COSMOS_ACCEPTANCE_TESTS.md).

## Подготовка

Проверить Node.js/npm/Python и цепочку поставки:

```powershell
Set-Location .\cosmos-mastra-slice
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-environment.ps1
npm run supply-chain:preflight
```

После проверки registry metadata подготовить lock-файл, проверить закреплённые версии и установить зависимости Mastra. Все команды установки выполняются в каталоге интеграции:

```powershell
Set-Location ..\cosmos-mastra-bridge-integration
npm install --package-lock-only --ignore-scripts
Set-Location ..\cosmos-mastra-slice
npm run supply-chain:verify-lock
Set-Location ..\cosmos-mastra-bridge-integration
npm ci --ignore-scripts
npm audit signatures
npm audit
npm run check
```

Продолжать запуск стека следует только при успешной проверке подписей и отсутствии известных уязвимостей в `npm audit`. Не использовать `npm audit fix --force`: версии зависимостей меняются только согласованным обновлением manifest и lock-файла.

## Быстрый запуск Windows

После настройки локальных секретов и зависимостей запусти из корня репозитория START-COSMOS.cmd двойным щелчком или командой:

```powershell
.\scripts\start-cosmos.ps1
```

При первом запуске скрипт автоматически создаёт `.venv-gpt2giga` (через Python Launcher `py -3`, либо `python` из PATH), проверяет и при необходимости обновляет закреплённый `gpt2giga==0.3.3a1`, затем `python-docx` и `openpyxl`. Для этого требуется установленный Python 3 и доступ к PyPI. При последующих запусках зависимости повторно не устанавливаются, если они уже доступны. Скрипт проверяет Node.js, локальные .env и совпадение ключей Proxy/Mastra, затем запускает отсутствующие Bridge, GigaChat Proxy и Mastra, проверяет их локальные endpoints и открывает UI. Секреты не перезаписываются. Если порт уже занят, второй экземпляр не запускается.

Для остановки только процессов, запущенных этим скриптом, используй STOP-COSMOS.cmd или .\scripts\stop-cosmos.ps1. Ранее работавшие процессы не останавливаются.

Логи: cosmos-mastra-bridge-integration/workspace/launcher-logs/ (исключены из Git).

## Ручной запуск

Для отдельной диагностики запускай компоненты в отдельных окнах PowerShell.

```powershell
# 1. Windows Bridge + веб-интерфейс
cd windows-bridge
node --use-system-ca server.js

# 2. GigaChat Proxy
cd ..\gpt2giga-proxy
..\.venv-gpt2giga\Scripts\gpt2giga.exe

# 3. Mastra HTTP API
cd ..\cosmos-mastra-bridge-integration
npm run start
```

Для отдельной консольной диагностики вместо третьего шага можно запустить `npm run cli` (не одновременно с HTTP API, если требуется эксклюзивная работа агента).

Перед запуском локально скопировать:
- `gpt2giga-proxy/.env.example` → `gpt2giga-proxy/.env`
- `cosmos-mastra-bridge-integration/.env.example` → `cosmos-mastra-bridge-integration/.env`

В локальном `.env` Mastra указать API key, который принимает GigaChat Proxy. Не отправлять секреты в чат/GitHub. Установку зависимостей Mastra выполнять только после прохождения preflight.

Открыть UI: http://127.0.0.1:47821

## Безопасность

- Не добавлять API keys, GigaChat credentials, Bridge bearer token, browser profile, cookies, локальные базы и резервные копии в Git.
- Использовать только loopback binding для локальных сервисов.
- Записи/отправки/публикации и другие значимые действия должны требовать явного подтверждения.
- Не выполнять автоматический повтор неизвестных операций записи.
- Секреты из ранее переданных токенов необходимо ротировать.

## Актуальное состояние интеграции

- Текущая интеграционная ветка: `fix/mastra-version-sync-2026-12-17`.
- Консолидированный PR #33 объединён 18.12.2026; PR #30 закрыт как заменённый PR #33.
- Зафиксированные версии: Windows Bridge `0.7.13`, Mastra HTTP API `0.1.5`, GigaChat Proxy `gpt2giga==0.3.3a1`.
- GitHub Actions для PR #33: 2/2 jobs passed (Bridge/UI/PowerShell regression checks и Mastra runtime smoke с локальными test doubles).
- Диагностический сценарий Windows: `scripts/test-cosmos-stack.ps1`.
- **Windows E2E ещё не подтверждён**: Edge Default/CDP, личные credentials GigaChat, реальные загрузки файлов и жизненный цикл процессов необходимо проверить на целевом ПК.
- Это интеграционная сборка для проверки, а не заявление о production-ready релизе. Android-каркас и его llama.kt submodule остаются отдельным компонентом репозитория.
