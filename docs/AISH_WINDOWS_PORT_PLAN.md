# План нативного Windows-порта AISH для CosmosAssistant

## Целевая архитектура

```text
CosmosAssistant Web UI (existing HTML/CSS/JS)
                 |
        localhost HTTP API
                 |
      Cosmos AISH Windows Host
                 |
      AISH headless agent engine
       /       |        |       \
   LLM loop  Memory   Skills   MCP
       |
  GigaChat proxy (127.0.0.1:8090)
       |
    GigaChat cloud
```

Qt/QML UI, Linux TUI, Mastra runtime и прежний Bridge не являются целевым ядром. Старые сервисы удаляются из запуска только после прохождения новых Windows acceptance tests.

## Перенос по слоям

### 1. Зафиксировать исходный AISH
Использовать vendored fork/commit, зафиксированный в UOS-AI-Libre. Не обновлять upstream в середине порта без отдельного diff-а и повторного аудита.

### 2. Выделить portable agent core
Оставить оригинальную реализацию там, где она не зависит от Unix host:
- LLM conversation/tool loop;
- provider abstraction;
- context assembly;
- session persistence и SQLite;
- memory;
- skills registry/trust;
- planning/subagents;
- audit/event contracts;
- MCP protocol logic.

Проверять каждый crate отдельно на Windows target. Наличие переносимого Rust-кода не означает, что crate уже собирается под Windows.

### 3. Реализовать Windows host tools
Первый набор:
- PowerShell command tool с ограничением timeout/output;
- file read/write/edit/undo;
- glob/grep;
- Python execution через выбранный Python executable;
- HTTP web fetch/search;
- ask-user и plan tools.

Команды выполнять через `tokio::process::Command`, не через shell-string interpolation. Передавать аргументы отдельными элементами, фиксировать cwd, ограничивать environment, stdout/stderr и timeout. Отмена и завершение дерева процессов должны использовать Windows Job Objects или эквивалентный проверенный механизм.

Не выдавать PowerShell за Bash: tool name, schema, prompt и политика должны явно указывать PowerShell.

### 4. Сохранить security semantics
Перенести policy parser, risk classification, secret scanner, approvals и audit. Unix sandbox нельзя просто отключить с переходом к unrestricted execution. Пока Windows sandbox не реализован, опасные классы команд должны блокироваться или требовать явного подтверждения в соответствии с политикой.

### 5. MCP
Сначала проверить HTTP Streamable MCP. Затем реализовать stdio transport с Windows process lifecycle. Unix domain sockets заменить на named pipes или loopback TCP только там, где это действительно требуется.

### 6. Headless adapter
Сделать локальный HTTP adapter поверх AISH service API:
- session create/list/resume/delete/rename;
- message send;
- SSE events: content, reasoning, tool start/end, approval, interaction, turn done, error, cancelled;
- approve/respond/cancel;
- tool catalog, provider config, policy, memory, skills, MCP, audit.

События должны сохранять семантику AISH, а не превращаться в текстовые заглушки.

### 7. GigaChat
Оставить существующий gpt2giga proxy на Windows. Настроить AISH как OpenAI-compatible Chat Completions client. Проверить реальные function/tool calls на используемой модели и текущем proxy package. Native GigaChat v2 tools не считать заменой локальным AISH tools: это разные механизмы.

### 8. Подключить UI
Сохранить Cosmos HTML/CSS/JS и заменить только API-клиент. UI должен отображать streaming, reasoning (если включено), tool events, approvals, errors, cancellation и историю.

## Порядок реализации

1. Windows build spike для portable crates.
2. Выделить и собрать minimal headless agent core.
3. Добавить PowerShell и Windows process host.
4. Подключить AISH event/session API.
5. Подключить GigaChat proxy и пройти tool round-trip.
6. Перенести policy/approval/audit без ослабления безопасности.
7. Добавить MCP HTTP, затем stdio.
8. Подключить Cosmos UI.
9. Windows CI + end-to-end acceptance.
10. Только после успешной приёмки удалить Mastra/старый Bridge из штатного запуска и обновить архив релиза.

## Ограничение текущего этапа

Этот документ фиксирует план порта, а не утверждает, что Windows runtime уже реализован. До успешного Windows build/test старый запускаемый стек должен оставаться нетронутым как резервный вариант.

## Реализованный первый Windows host slice (2027-01-02)

В `cosmos-aish-windows/native-host/` добавлен отдельный Rust crate `cosmos-aish-windows-host`:

- Windows-native PowerShell launch через SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe;
- явное allow-once approval value как обязательный параметр execution API;
- canonical workspace/cwd containment check;
- timeout 1–300 секунд;
- bounded stdout/stderr (до 1 MiB на поток) с конкурентным draining;
- отмена future/kill_on_drop, явное завершение/reap прямого процесса по timeout и Windows Job Object для завершения оставшихся дочерних процессов;
- Windows-specific build/test job в GitHub Actions.

Это host primitive, а не завершённый AISH tool adapter: он пока не подключён к `aish-chat`, policy engine или UI approval event. Job Object закрывает оставшиеся процессы дерева после завершения/отмены команды. Назначение процесса в Job Object происходит сразу после создания, поэтому это надзор за временем жизни процессов, а не pre-execution sandbox. Не публиковать этот primitive как открытый HTTP endpoint.

CI должен выполнить `cargo test` и `cargo check --target x86_64-pc-windows-msvc` на `windows-latest`; до результата нельзя заявлять, что crate проверен компилятором Windows.
