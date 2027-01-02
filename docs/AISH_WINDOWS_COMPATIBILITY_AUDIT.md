# AISH → CosmosAssistant: аудит совместимости с нативной Windows

Дата аудита: 2027-01-02

Целевая ветка CosmosAssistant: `дип27`.

## Краткий вывод

AISH нельзя подключить к текущей Windows-сборке простым копированием Linux-бинарника или прямой сборкой всего workspace. Основная агентная логика написана на Rust и в значительной части отделена от UI, однако транзитивный граф `aish-chat` включает Linux/Unix-зависимые системные инструменты.

Правильная стратегия — сохранить AISH как источник агентной логики, а системный слой исполнения адаптировать под Windows. Не переносить Linux TUI/Qt UI и не устанавливать WSL2.

## Зафиксированный источник

UOS-AI-Libre содержит vendored AISH:

- upstream fork: `LFRon/aish-enhanced`
- зафиксированный commit: `e91ef12de8d4aac06923a7d9a17390fc12bdae0`
- источник метаданных: `vendor/aish/VENDORED_FROM`, `vendor/aish/VENDORED_COMMIT`
- vendored версия workspace: 1.1.0, Rust edition 2021, минимальный Rust 1.89
- в этой версии присутствует `aish-chat` — headless API для внешнего UI.

Не подменять этот источник текущей веткой `AI-Shell-Team/aish` без повторного сравнения: актуальная структура официального репозитория отличается, а `aish-chat` в его текущем дереве не найден.

## Что переносимо концептуально и по коду

| Компонент | Оценка | Действие |
|---|---|---|
| `aish-chat` event/session API | Переносимая Rust-логика, но граф зависимостей пока не Windows-buildable | Сохранить API-контракт и адаптировать зависимости |
| LLM loop, OpenAI-compatible provider | Вероятно переносимы | Подключить через локальный GigaChat proxy и проверить tool round-trip |
| Конфигурация и модельные профили | В основном переносимы | Перенести YAML/config semantics, пути сделать Windows-aware |
| SQLite sessions/history/audit | Переносимы | Сохранить схему и миграции |
| Memory, Skills, prompt assembly, plan logic | В основном переносимы | Проверить compile/test под Windows; сохранить оригинальную логику |
| MCP HTTP transport | Потенциально переносим | Проверить отдельно от stdio/process management |
| MCP stdio transport | Требует адаптации | Переписать запуск/остановку дочерних процессов под Windows |
| File tools, glob/grep, web tools | В основном переносимы | Проверить пути, кодировки, права и атомарную запись на Windows |
| Python execution | Требует адаптации | Удалить Unix-only `CommandExt`; использовать Windows process/job supervision |
| Bash tool | Непереносим как есть | Заменить на PowerShell tool, не эмулировать Bash |
| PTY/interactive shell/daemon | Linux/Unix-specific | Не переносить; отдельный Windows process backend, при необходимости позже ConPTY |
| Unix sockets, fd operations, signals | Linux/Unix-specific | Named pipes / TCP loopback / Windows process APIs по необходимости |
| Linux sandbox daemon / mount / overlay | Непереносим как есть | Сначала сохранить policy/risk evaluation; Windows sandbox — отдельная реализация |
| Linux TUI и Qt/QML bridge | Не нужны Cosmos UI | Не переносить |
| Cosmos HTML/CSS/JS UI | Нативно работает в Windows | Сохранить |
| GigaChat proxy | Уже работает в Windows-проекте | Сохранить как модельный транспорт; провести live tool-call тест |

## Подтверждённые блокеры в исходниках

1. Workspace AISH включает `nix` и `libc` как системные зависимости.
2. `aish-pty` использует `std::os::fd`, `nix::unistd`, файловые дескрипторы, PTY и Unix IPC.
3. `aish-tools` безусловно зависит от `aish-pty`; headless `aish-chat` импортирует `BashTool` и регистрирует его в tool pool.
4. Python tool использует `std::os::unix::process::CommandExt`.
5. `aish-mcp` напрямую зависит от `nix` и `libc`; stdio lifecycle требует отдельного Windows-порта.
6. Security sandbox runtime содержит Unix-oriented process/socket/mount реализации.
7. Проверенная CI-конфигурация upstream AISH выполняет тесты на Ubuntu Linux (AMD64/ARM64); Windows build/test job не обнаружен.

Следствие: нельзя объявлять AISH совместимым с Windows до появления Windows target CI и успешного `cargo check/test` на Windows runner.

## GigaChat: предварительная совместимость

Cosmos уже содержит Windows-совместимый `gpt2giga` proxy. AISH использует OpenAI-compatible provider с поддержкой streaming и tools. Proxy документирует преобразование Chat Completions, включая локальные function calls, tool-result continuation и streaming.

Предлагаемая конфигурационная связка:

- AISH provider: OpenAI Chat Completions
- API base: `http://127.0.0.1:8090/v1`
- API key: локальный proxy key, не GigaChat credentials
- model: фактический идентификатор модели, возвращаемый proxy

Это архитектурно совместимо, но не считается подтверждённым до теста полного цикла: запрос с tools → tool_calls → выполнение локального инструмента → tool result → финальный ответ. Проверять именно закреплённую в Cosmos версию `gpt2giga==0.3.3a1`, а не предполагать совместимость по документации другой версии.

### Дополнительный блокер: сохранение состояния tool calls GigaChat v2

При проверке исходников найден отдельный протокольный риск, не связанный с Windows:

- AISH `aish-llm::ToolCall` вручную десериализует только `id`, `function.name` и `function.arguments`, а сериализатор повторно отправляет только эти поля.
- Потоковый parser и accumulator tool calls также собирают только id/name/arguments.
- `aish_core::ContextToolCall` и преобразование истории в `aish-chat` хранят только id/name/arguments.

Документация gpt2giga указывает, что для корректного повторного проигрывания GigaChat v2 tool calls клиент должен сохранять отдельное поле `tools_state_id` вместе с исходным tool call; это поле нельзя заменять обычным call id. Поэтому прямое подключение AISH к `/v2` пока нельзя считать совместимым для многошагового tool loop.

Требуемая доработка AISH fork:

1. Добавить опциональный `tools_state_id` в `ToolCall` и `ContextToolCall` с backward-compatible serde defaults.
2. Сохранять/восстанавливать его при сериализации ChatMessage и истории сессий.
3. Расширить SSE ToolCallDelta parser и streaming accumulator.
4. Добавить regression tests на два последовательных tool calls с сохранением state id через history round-trip.
5. Проверить `/v1` отдельно: не переносить выводы о v2 на v1 и не включать v2 без этого патча.

Таким образом, GigaChat + AISH — перспективная связка, но её протокольная совместимость ещё не подтверждена. Текущий документ намеренно не объявляет её готовой.

## Обязательные критерии приёмки

- [ ] Чистая сборка Windows x64 без WSL, Bash и Unix compatibility layer.
- [ ] UI подключается к локальному headless runtime через loopback HTTP.
- [ ] GigaChat возвращает корректный tool call и принимает результат инструмента.
- [ ] Отмена задачи действительно останавливает дочерний процесс.
- [ ] Approval flow блокирует действие до явного решения пользователя.
- [ ] File tools не обходят workspace/policy boundaries.
- [ ] SQLite history, audit, memory и skills сохраняются после перезапуска.
- [ ] MCP HTTP работает; MCP stdio включается только после Windows-проверок.
- [ ] Отсутствие Linux sandbox не приводит к молчаливому разрешению опасных операций.
- [ ] Windows CI проходит compile, tests и smoke tests.

## Источники

- UOS-AI-Libre: https://github.com/Fedora-Remix-DDE/UOS-AI-Libre
- AISH upstream fork pinned by UOS: https://github.com/LFRon/aish-enhanced
- AISH official repository: https://github.com/AI-Shell-Team/aish
- gpt2giga compatibility: https://github.com/ai-forever/gpt2giga/blob/main/docs/api-compatibility.md
- gpt2giga integrations: https://github.com/ai-forever/gpt2giga/blob/main/docs/integrations.md
