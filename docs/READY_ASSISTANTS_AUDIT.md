# Аудит готовых агентных ядер для CosmosAssistant

Дата: 2027-01-02  
Рабочая ветка: `дип27`  
Целевая архитектура: существующий Cosmos UI + локальный GigaChat proxy + готовое агентное ядро + Windows-инструменты.

## Краткий вывод

**Первый кандидат для пилота — OpenClaw Gateway.** Он лучше остальных соответствует схеме «оставить Cosmos UI, подключить готовое ядро как локальный сервис»: у Gateway есть документированный WebSocket-протокол для сторонних WebChat/operator-клиентов, история сессий, события и approvals. Есть нативный Windows Hub/Node и custom OpenAI-compatible provider.

**Но OpenClaw пока не совместим с GigaChat v2 tool-state без адаптации.** В просмотренном OpenAI Chat Completions adapter история преобразуется из внутреннего формата `ToolCall` в обычные поля `id/type/function`; поле GigaChat `tools_state_id` в этом преобразовании не обнаружено. До live round-trip теста нельзя подключать его к v2 и считать цикл инструментов рабочим.

PyGPT — сильный самостоятельный desktop assistant, но не лучший backend для Cosmos UI: у него собственная тяжёлая UI/runtime-архитектура, а сохранённая история tool calls повторно собирается из `id/name/arguments` без GigaChat state id. Кроме того, исходный проект ограничивает Python версией `<3.14`; текущий Python пользователя 3.14 нельзя использовать для установки из исходников без отдельного совместимого окружения. MIT позволяет выборочно переиспользовать код с сохранением уведомления о лицензии, но не оправдывает перенос всего приложения.

OpenUltron имеет нативный Windows путь, Apache-2.0 и backend API, но его просмотренный OpenAI-compatible engine также извлекает только `id/name/arguments`, не хранит неизвестную metadata, а streaming-путь выдаёт текстовые дельты и не собирает streaming tool calls. Требует Python 3.11–3.13, Rust/MSVC build tools и около 5 GB свободного места. Для этого ПК не первый выбор.

## Сравнение кандидатов

| Проект | Windows без WSL2 | Свой UI можно оставить | GigaChat OpenAI-compatible | Tool-state v2 | Решение |
|---|---|---|---|---|---|
| OpenClaw | Да: Windows Hub/Node; native Gateway зависит от проверки поддержки ОС | Да: документирован сторонний Gateway client | Да, custom OpenAI-compatible endpoint | Не подтверждён; в adapter state id не найден | **Пилот №1** |
| PyGPT | Да, Windows installer; исходники требуют Python <3.14 | Теоретически, но это desktop app, не headless backend | Да, custom provider | История tool calls пересобирается без state id | Резерв / отдельный desktop benchmark |
| OpenUltron | Да, native PowerShell install | Да, есть backend API; UI отдельный | Есть generic OpenAI-compatible engine | Теряется в просмотренном engine; stream не сохраняет tool calls | Не брать первым |
| OpenHands / Agent Canvas | Да, но локальная sandbox/Docker-конфигурация добавляет требования | Да, как внешний backend | BYO model, но интеграция требует отдельной настройки | Не проверено | Слишком developer-centric для основного ядра |
| OpenCode | Windows возможен; фокус на coding agent | Да, как внешний coding tool | Custom providers | Не проверено | Подключать позже как отдельный coding agent |
| AISH | Windows порт не завершён | Да, headless API предполагался | OpenAI-compatible | В исходной модели state id не сохранялся | Не продолжать порт до сравнения с OpenClaw |
| Hermes Agent | Windows native не подтверждён; ранее требовал WSL2 | Неясно | Не проверено | Не проверено | Не выбирать без точной ссылки на Desktop-проект |

## Технические находки

### OpenClaw

Проверено:
- MIT license.
- Нативный Windows Hub: tray, chat, Gateway setup/remote connection, Windows node и local MCP server.
- Windows node предоставляет разрешаемые политикой возможности: screen snapshot, system.run, browser, camera, speech и др.
- Gateway поддерживает custom OpenAI-compatible Chat Completions endpoint.
- Документирован внешний Gateway client: WebSocket, device pairing, scopes `operator.read` / `operator.write`, `chat.send`, `chat.history`, `sessions.list`, session subscriptions и approval events.
- Windows Gateway может устанавливаться нативно только если Windows сообщает о поддержке; в противном случае Windows Hub предлагает WSL2 Gateway либо подключение к существующему Gateway. Не считать native Gateway гарантированным до проверки на ПК.
- Установленная у пользователя Node 24.22.1 выше минимального порога 24.16.0, но ниже рекомендованного security patch 24.24.0+ из текущих install docs.

Ограничение:
- В `packages/ai/src/openai-completions-messages.ts` внутренние assistant tool calls сериализуются как OpenAI `id/type/function.name/function.arguments`. GigaChat `tools_state_id` в этом adapter path не обнаружен. Нужен собственный provider adapter/patch и regression tests на streaming + non-streaming + повторную сериализацию истории.
- Не копировать Windows Hub UI: Cosmos UI остаётся единственным пользовательским интерфейсом. Использовать Gateway как локальный сервис и его документированный client protocol.

### PyGPT

Проверено:
- MIT license.
- Custom OpenAI-compatible provider задаётся через Settings; normal Chat использует Chat Completions.
- Имеются Agents (Chat/Orchestrator/Swarm), Skills, plugins, MCP, RAG, computer use, memory.
- Исходники требуют Python `>=3.10,<3.14`.
- В `provider/api/openai/chat.py` при восстановлении tool loop assistant message строится заново из `id`, `function.name`, `function.arguments`; неизвестное поле `tools_state_id` не переносится в восстановленное сообщение.
- У проекта своя полноценная desktop UI/runtime. Для встраивания только agent engine потребуется существенная работа по отделению backend от UI и его зависимостей.

Решение:
- Не вендорить PyGPT целиком в Cosmos.
- Оставить как контрольный benchmark для сравнения качества агентов/инструментов и возможный источник отдельных MIT-компонентов после проверки зависимостей.

### OpenUltron

Проверено:
- Apache-2.0.
- Native Windows installer требует Python 3.11–3.13, Git и около 5 GB свободного места; desktop-native путь использует Rust/MSVC.
- Generic `OpenAICompatEngine` отправляет запросы на `/v1/chat/completions`.
- Non-streaming response parser сохраняет tool call id/name/arguments, но не неизвестные поля ответа/metadata.
- Streaming path извлекает только текстовые delta и не собирает tool call deltas.
- Текущая конфигурация пользователя Python 3.14.11 не подходит для проекта без отдельной установки Python 3.13.

Решение:
- Не устанавливать на текущем этапе.
- Возвращаться только если OpenClaw не пройдёт Windows/GigaChat acceptance tests и будет подтверждена необходимость отдельного Rust/Python backend.

### OpenHands, OpenCode, Hermes

- OpenHands/Agent Canvas — мощный developer workflow, но Docker/sandbox и coding-centric модель делают его избыточным для главного Cosmos runtime.
- OpenCode полезнее как отдельный coding agent, а не системное ядро управления Windows.
- Для «Hermes Desktop» не была предоставлена точная ссылка на конкретный продукт; Hermes Agent и сторонние desktop-клиенты нельзя считать одним и тем же проектом.

## Предлагаемая целевая схема

```text
Cosmos UI (существующий интерфейс)
       |
       | WebSocket Gateway Client / local adapter
       v
OpenClaw Gateway (Windows, loopback)
       |                         |
       | model provider          | paired Windows node
       v                         v
GigaChat compatibility      Windows capabilities
adapter / gpt2giga           screen / browser / system tools
       |
       v
GigaChat cloud

Cosmos Bridge остаётся отдельной границей безопасности для собственных локальных инструментов и approvals.
```

Принципиальные условия:
1. Не менять и не удалять существующий UI.
2. Не удалять текущие Bridge/Mastra файлы и не менять старый запуск до подтверждения нового стека.
3. GigaChat v2 tool state сохранять как непрозрачные данные: assistant tool-call message, streaming accumulator, persisted history и повторный запрос.
4. Не допускать автоматического обхода Cosmos confirmation boundary. OpenClaw node permissions/exec approvals и Cosmos Bridge approvals должны быть согласованы, а не заменять друг друга.
5. Не включать произвольный shell или файловые операции без локальной политики и approval.
6. Секреты GigaChat и токен Gateway хранить только локально, не в Git и не в browser localStorage.
7. Перед установкой проверить объём загрузки/установки, свободное место и фактический native Gateway availability на Windows 11 пользователя.

## План пилота OpenClaw

1. Зафиксировать точную версию OpenClaw и Windows Hub; не использовать плавающий `latest` в воспроизводимой сборке.
2. Проверить установку Gateway нативно на Windows без WSL2. Если native Gateway недоступен — остановиться и оценить remote/local CLI вариант; WSL2 не устанавливать автоматически.
3. Поднять Gateway только на loopback и подключить его Windows node с минимальными permissions.
4. Подключить Cosmos UI как сторонний Gateway client через официальный protocol/client package, не заменяя UI Control UI.
5. Реализовать GigaChat v2 adapter patch: state id round-trip для обычного ответа и SSE streaming, с сохранением истории.
6. Прогнать тесты: обычный чат, один tool call, несколько/parallel calls, streaming, restart между tool call и tool result, отказ/timeout, отмена, approval, повторный запрос.
7. Только после PASS — подготовить отдельный интеграционный commit в этой же ветке `дип27`, затем полный архив проекта. Не создавать новые ветки.

## Источники

- OpenClaw Windows: https://docs.openclaw.ai/platforms/windows
- OpenClaw custom OpenAI providers: https://docs.openclaw.ai/providers/openai-compatible
- OpenClaw Gateway client: https://docs.openclaw.ai/gateway/clients
- OpenClaw Gateway transport: https://docs.openclaw.ai/gateway/protocol/transport
- OpenClaw source adapter: https://github.com/openclaw/openclaw/blob/main/packages/ai/src/openai-completions-messages.ts
- PyGPT docs: https://pygpt.readthedocs.io/en/latest/intro.html
- PyGPT custom providers: https://pygpt.readthedocs.io/en/latest/models.html
- PyGPT source tool loop: https://github.com/szczyglis-dev/py-gpt/blob/master/src/pygpt_net/provider/api/openai/chat.py
- PyGPT license/dependencies: https://github.com/szczyglis-dev/py-gpt/blob/master/LICENSE and https://github.com/szczyglis-dev/py-gpt/blob/master/pyproject.toml
- OpenUltron Windows guide: https://github.com/codeWithNitish01/OpenUltron/blob/main/docs/getting-started/windows-native.md
- OpenUltron OpenAI engine: https://github.com/codeWithNitish01/OpenUltron/blob/main/rust/crates/ultron-engine/src/openai_compat.rs
- OpenUltron license/dependencies: https://github.com/codeWithNitish01/OpenUltron/blob/main/LICENSE and https://github.com/codeWithNitish01/OpenUltron/blob/main/pyproject.toml
