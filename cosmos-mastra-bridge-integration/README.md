# Cosmos Mastra–Bridge integration

CLI-агент Mastra для Windows Bridge и GigaChat Proxy.

## Подключения

- Windows Bridge: `http://127.0.0.1:47821`
- GigaChat Proxy: `http://127.0.0.1:8090/v1`
- Bridge token читается из локального файла `%USERPROFILE%\.cosmos-pc-bridge\access-token` или из переменной окружения.
- Инструменты загружаются динамически через `GET /api/agent/tools`.

## Установка

1. Скопируйте `.env.example` в `.env` и заполните локальный API key прокси.
2. Перед установкой зависимостей пройдите проверки из `../cosmos-mastra-slice`.
3. После одобрения версий выполните `npm install --ignore-scripts`, затем проверьте `npm audit signatures` и `npm audit`.
4. Проверьте синтаксис: `npm run check`.

## Запуск

Из каталога этого проекта:

```powershell
npm run start
```

Команды CLI:
- `/debug on` — включить отдельный технический журнал.
- `/debug off` — выключить журнал.
- `/clear` — очистить историю диалога.
- `/exit` — завершить работу.

## Разделение данных

- История: `workspace/cosmos-agent-history.json` — только пользовательские и ассистентские сообщения.
- Отладка: `workspace/cosmos-agent-debug.jsonl` — события инструментов, безопасно очищенные аргументы, длительность и ошибки; создаётся при включённой отладке.
- Runtime DB Mastra: `mastra-runtime.db`.

Обычный режим не печатает имена инструментов и трассировку. При сбое пользователь получает краткое понятное сообщение. Токены, пароли, cookies и API keys не должны попадать в журнал или Git.

## Ограничение интеграции

Эта версия запускается в CLI. Веб-интерфейс Windows Bridge пока не подключён к Mastra HTTP API. Отдельный HTTP-сервис Mastra и перенос approval в UI — следующий этап; не считать соединение интерфейса с Mastra завершённым.
