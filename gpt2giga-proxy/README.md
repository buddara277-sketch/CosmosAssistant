# GigaChat Proxy

Cosmos использует внешний Python-пакет `gpt2giga==0.3.2` как локальный OpenAI-compatible адаптер.

- Bind: `127.0.0.1:8090`
- Base URL: `http://127.0.0.1:8090/v1`
- API auth: включена; ключ должен совпадать с `GPT2GIGA_API_KEY` в локальном окружении Mastra.
- Conversation stitching по умолчанию выключен; состояние tool calls должно проверяться отдельно.

Исходный код самого пакета gpt2giga не входил в переданные архивы Cosmos. Репозиторий хранит точную версию зависимости, пример переменных и инструкцию, а не копию стороннего пакета.

## Установка и запуск в Windows

Создать отдельное виртуальное окружение и установить зависимость:

```powershell
py -3 -m venv .venv-gpt2giga
.\.venv-gpt2giga\Scripts\python.exe -m pip install -r .\gpt2giga-proxy\requirements.txt
```

Скопировать `gpt2giga-proxy/.env.example` в локальный `.env`, заполнить секреты и запускать из каталога, где находится этот `.env`:

```powershell
.\.venv-gpt2giga\Scripts\gpt2giga.exe
```

Не публиковать API key, GigaChat credentials или содержимое локального .env.
