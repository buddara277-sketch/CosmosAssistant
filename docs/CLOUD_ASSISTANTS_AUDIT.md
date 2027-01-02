# Обзор готовых облачных AI-ассистентов

Дата проверки: 2027-01-02  
Рабочая ветка: `дип27`  
Цель: получить готового облачного ассистента с веб-интерфейсом, подключить GigaChat API и пользоваться им через браузер Windows. Локальная установка на ПК не подходит. CosmosAssistant не является обязательной платформой.

## Краткий вывод

**Первым проверяем Dify Cloud.** У него есть готовый hosted web-интерфейс, публикация приложения как web app/API и официальный Marketplace-плагин GigaChat. Плагин заявляет chat, vision, function calling и embeddings, но в опубликованном описании указана совместимость с GigaChat API v1. Это самый короткий путь к работающему облачному ассистенту без установки на ПК.

Второй кандидат — **n8n Cloud**: сильнее в автоматизации процессов и подключении внешних сервисов. В актуальной документации появился API channel для опубликованных AI agents, но он отмечен Preview. Подключение произвольной модели возможно через custom OpenAI-compatible endpoint, однако GigaChat tool-state v2 требует отдельной проверки.

**Langflow** — хороший визуальный конструктор агентов и API/MCP flows, но hosted-вариант и эксплуатация требуют больше настройки. **Make AI Agents** — облачный SaaS, но custom provider connections доступны на платных планах и в документации перечислены главным образом OpenAI/Anthropic; прямой GigaChat не подтверждён.

**Flowise исключаем для нового внедрения:** проект завершил поддержку в 2026 году и репозиторий архивирован. **PyGPT и OpenClaw не соответствуют требованию «без установки на ПК» как самый простой готовый облачный сервис**: PyGPT — desktop app, OpenClaw Gateway — отдельный runtime, который нужно размещать и обслуживать.

## Сравнение

| Платформа | Готовый облачный веб-интерфейс | GigaChat | Агентные инструменты | API / встраивание | Итог |
|---|---|---|---|---|---|
| Dify Cloud | Да | Есть Marketplace-плагин GigaChat; заявлен API v1 и function calling | Tools, workflows, knowledge, MCP/tool integrations | Web app, API, embed, MCP server | **Пилот №1** |
| n8n Cloud | Да | Через custom OpenAI-compatible endpoint потенциально; нужен live test | AI Agent, tools, workflows, sub-agents | API channel (Preview), webhooks | Пилот №2 для автоматизаций |
| Langflow | Hosted-варианты есть; конкретный cloud hosting зависит от провайдера | OpenAI-compatible provider; проверить GigaChat API и tool loop | Agents, components, MCP | API и MCP server | Резерв для low-code |
| Make AI Agents | Да | Прямой GigaChat не подтверждён; custom provider ограничен доступными типами/планом | AI Agents + сценарии Make | Make platform/API | Не первый выбор |
| Flowise | Hosted service существовал | Технически OpenAI-compatible | Agentflow, tools, MCP | API | **Не использовать:** EOL/архив |
| PyGPT | Нет, это desktop app | Custom OpenAI-compatible provider, но tool-state v2 не подтверждён | Agents, Skills, MCP, memory | Не готовый hosted Gateway | Не соответствует требованию |
| OpenClaw | Не является turnkey SaaS; Gateway нужно разместить отдельно | Custom OpenAI-compatible, tool-state v2 требует адаптации | Gateway, tools, nodes, skills | Gateway WebSocket | Сложнее, чем нужно для первого запуска |

## Почему Dify Cloud — первый выбор

Официальная страница Dify Cloud описывает managed platform без самостоятельного развёртывания. Собранное приложение можно опубликовать как web app, website embed, API или MCP server.

В Dify Marketplace найден плагин **GigaChat** (shamspias/gigachat), помеченный Verified by Dify. Его описание заявляет:
- совместимость с GigaChat API v1;
- текстовый чат и streaming;
- function calling / tool use;
- vision;
- embeddings;
- настройку API key, scope и optional Base URL.

### Ограничение GigaChat

Плагин заявляет API v1. Нельзя автоматически считать его совместимым с gpt2giga v2 или переносом `tools_state_id`. До подтверждения на реальном вызове считаем:
- обычный чат — ожидаемо поддержан;
- function calling — заявлен разработчиком плагина;
- GigaChat v2 `tools_state_id` round-trip — **не подтверждён**;
- доступ к локальному `http://127.0.0.1:8090` из облака невозможен напрямую. Для Dify Cloud нужно использовать публичный GigaChat API и ключ, либо отдельно размещённый доступный из облака HTTPS gateway. Не публиковать локальный proxy без аутентификации и TLS.

## План быстрого пилота Dify Cloud

1. Открыть официальный Dify Cloud в браузере Windows и создать аккаунт/workspace.
2. В Marketplace установить GigaChat plugin.
3. В Model Provider добавить GigaChat API credentials и правильный scope, не помещая ключ в Git или клиентский браузер.
4. Создать Chatbot / Agent app.
5. Сначала проверить обычный ответ GigaChat.
6. Затем проверить один tool call, последовательность из двух tool calls, streaming и сохранение истории.
7. Добавить только безопасные инструменты: HTTP-запросы к разрешённым API и поиск. Не подключать управление ПК и произвольный shell на первом этапе.
8. Опубликовать web app и открыть его по адресу Dify в браузере на ПК.

Если плагин не проходит function-calling тесты, не переписывать всё приложение: сравнить с n8n Cloud custom endpoint или создать минимальный адаптер, который сохраняет GigaChat state.

## Что реально переносим в Git

В Git храним только воспроизводимые материалы:
- этот аудит и критерии выбора;
- инструкции настройки;
- экспорт workflow/app configuration, если платформа позволяет экспорт без секретов;
- собственные безопасные tool definitions и тестовые сценарии.

**Не переносим в Git API keys, OAuth tokens, cookies, пароли, реальные пользовательские данные или экспорт, содержащий секреты.** Сам Dify Cloud не нужно зеркалить в репозиторий: это уже работающий SaaS. Пользователь открывает его напрямую в браузере.

## Acceptance tests для облачного ассистента

- [ ] Веб-интерфейс открывается на ПК без локальной установки.
- [ ] GigaChat отвечает через API.
- [ ] Контекст диалога сохраняется между сообщениями.
- [ ] Один tool call завершается корректно.
- [ ] Два последовательных tool calls завершаются корректно.
- [ ] Streaming не теряет tool-call данные.
- [ ] Ошибка инструмента не маскируется как успешный ответ.
- [ ] Секреты хранятся на стороне сервиса и не попадают в экспорт.
- [ ] Опасные действия требуют отдельного подтверждения.

## Источники

- Dify Cloud: https://dify.ai/dify-cloud
- Dify Cloud model providers: https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers
- Dify GigaChat plugin: https://marketplace.dify.ai/plugin/shamspias/gigachat
- Dify OpenAI-compatible plugin: https://marketplace.dify.ai/plugin/langgenius/openai_api_compatible
- n8n Agent API channel: https://docs.n8n.io/build/build-and-manage-agents/api/
- n8n custom endpoint model documentation: https://docs.n8n.io/advanced-ai/
- Langflow OpenAI-compatible provider: https://docs.langflow.org/1.13.0/bundles-openai-compatible
- Langflow MCP and tools: https://docs.langflow.org/
- Make AI Agents: https://help.make.com/create-your-first-ai-agent
- Flowise repository/status: https://github.com/FlowiseAI/Flowise
