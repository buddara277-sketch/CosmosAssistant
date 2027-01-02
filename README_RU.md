# CosmosAssistant — Windows-ассистент

> **Переход на готовое агентное ядро в работе.** Выбран первый пилот — OpenClaw Gateway: существующий Cosmos UI + OpenClaw Gateway + GigaChat Proxy + Windows Bridge. Целевой запуск — нативный Windows без обязательного WSL2. Ветка содержит отдельный адаптер Gateway Client, но он пока не подключён к чату и не заменяет текущий Bridge/Mastra запуск. До прохождения GigaChat v2 и Windows acceptance-тестов старый стек остаётся резервом. Сравнение кандидатов: [аудит готовых ассистентов](docs/READY_ASSISTANTS_AUDIT.md) · [адаптер OpenClaw](cosmos-openclaw-integration/README.md).

**Назначение:** настольный AI-ассистент для Windows с облачной моделью GigaChat, управлением браузером Edge, локальными инструментами ПК и обработкой документов.

> Android-приложение с локальными моделями на телефоне — отдельный проект и не входит в этот репозиторий.

## Компоненты

- **Windows Bridge** — локальный HTTP API, веб-интерфейс и инструменты Windows/Edge/Office (`127.0.0.1:47821`).
- **GigaChat Proxy** — адаптер API GigaChat (`127.0.0.1:8090`).
- **Mastra HTTP API** — диалог, планирование, маршрутизация модели и вызов инструментов (`127.0.0.1:8091`).
- **Документы и интеграции** — поиск/чтение/создание файлов, таблиц, презентаций и GitHub Monitor в пределах доступных разрешений.

## Требования

- Windows 10/11 x64.
- Node.js 22.12+ (рекомендуется Node.js 24).
- Python 3 и Python Launcher (для GigaChat Proxy и Office-зависимостей).
- Edge.
- Действующие credentials GigaChat.
- Для Mastra: доступ к npm registry на этапе установки зависимостей.

## Установка и запуск

1. Скачай ZIP проекта или клонируй репозиторий.
2. Создай локальные файлы конфигурации из шаблонов:
   - `gpt2giga-proxy/.env.example` → `gpt2giga-proxy/.env`
   - `cosmos-mastra-bridge-integration/.env.example` → `cosmos-mastra-bridge-integration/.env`
3. Заполни секреты локально. Не отправляй их в чат и не добавляй в Git.
4. Выполни supply-chain preflight и установку зависимостей по командам из [README.md](README.md).
5. Запусти `START-COSMOS.cmd` или `scripts/start-cosmos.ps1`.
6. Открой `http://127.0.0.1:47821`.

Для остановки используй `STOP-COSMOS.cmd` или `scripts/stop-cosmos.ps1`. Скрипт должен останавливать только процессы, принадлежащие этому стеку.

## Проверки

Локальная диагностика сервисов и Edge:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-cosmos-stack.ps1
```

Пропуск Edge допускается только как частичная проверка:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-cosmos-stack.ps1 -SkipEdge
```

CI проверяет синтаксис Bridge/Mastra/PowerShell, регрессионные контракты, границу подтверждений Bridge и runtime-сценарий Mastra с локальными тестовыми doubles. Обычное открытие URL в Edge выполняется через Windows в стандартном профиле Default и не требует CDP, Remote debugging или edge://inspect. Интерактивное управление DOM остаётся необязательным и работает только при уже доступном CDP. CI не заменяет проверку реальных GigaChat credentials и Windows-процессов на целевом ПК.

## Безопасность

- Сервисы привязаны к loopback.
- Секреты, токены, cookies и профили браузера не должны попадать в Git.
- Значимые действия в браузере должны проходить через Bridge confirmation.
- Не отключай проверки и не обходи подтверждения ради успешного теста.

## Deepin 27 Edition

Выборочно перенесены глобальная память и повторно используемые навыки. Подробности — в docs/DEEPIN27_PORT.md. Для запуска используй START-COSMOS-DEEPIN27.cmd.

## Текущее состояние

Версии компонентов и ограничения интеграции описаны в [README.md](README.md). До успешного полного Windows E2E теста проект считается интеграционной сборкой, а не production-ready релизом.
