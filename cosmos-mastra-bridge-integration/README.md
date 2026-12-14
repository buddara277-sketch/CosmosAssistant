# Cosmos Mastra–Bridge integration

Этот каталог содержит CLI-интеграцию Mastra с Windows Bridge и GigaChat Proxy.

## Состав

- `scripts/bridge-agent.mjs` — точка запуска агента Mastra.
- Bridge URL по умолчанию: `http://127.0.0.1:47821`.
- GigaChat Proxy URL по умолчанию: `http://127.0.0.1:8090/v1`.
- Bridge token читается из локального файла `%USERPROFILE%\.cosmos-pc-bridge\access-token` или из переменной окружения.

## Запуск

Из корня `cosmos-mastra-slice`:

```powershell
node --env-file=.env .\cosmos-mastra-bridge-integration\scripts\bridge-agent.mjs
```

Переменные лимитов:

- `COSMOS_AGENT_MAX_STEPS=24`
- `COSMOS_AGENT_MAX_TOOL_CALLS=30`
- `COSMOS_BRIDGE_TIMEOUT_MS=120000`

## Важно

Текущая версия — CLI-агент. Веб-интерфейс пока не подключён к Mastra HTTP API; это отдельный следующий этап. Не считать UI/HTTP-интеграцию реализованной до появления и проверки соответствующего сервера.

Секреты не хранить в Git. Не коммитить `.env`, токены, ключи GigaChat, cookies, локальные базы и историю пользователя.
