# GigaChat Proxy

Cosmos использует внешний Python-пакет `gpt2giga==0.3.3a1` как локальный OpenAI-compatible адаптер.

- Bind: `127.0.0.1:8090`
- Base URL: `http://127.0.0.1:8090/v1`
- API auth: включена; ключ должен совпадать с `GPT2GIGA_API_KEY` в локальном окружении Mastra.
- Conversation stitching по умолчанию выключен; состояние tool calls должно проверяться отдельно.
- Для Windows по умолчанию используется `GIGACHAT_ASYNC_BACKEND=aiohttp` (HTTP/1.1) как совместимый транспорт к GigaChat; проверка TLS остаётся включённой.

Исходный код самого пакета gpt2giga не входил в переданные архивы Cosmos. Репозиторий хранит точную версию зависимости, пример переменных и инструкцию, а не копию стороннего пакета.

## Транспорт GigaChat на Windows

В релизе `0.3.3a1` основной HTTPX2-транспорт SDK используется по умолчанию. Если соединение с OAuth/API GigaChat завершается `upstream_connection_error`, Cosmos выставляет `GIGACHAT_ASYNC_BACKEND=aiohttp` и использует альтернативный HTTP/1.1 backend, который входит в установленный extra `gigachat[aiohttp]`. Это не отключает проверку сертификатов: `GIGACHAT_VERIFY_SSL_CERTS=True` сохраняется. Параметр добавляется лаунчером в существующий локальный `.env`, только если он ещё не задан; явно заданное пользователем значение не перезаписывается.

При запуске лаунчер временно удаляет унаследованную из Windows переменную процесса `GPT2GIGA_API_KEY` только на момент создания дочерних процессов и сразу восстанавливает её в самом лаунчере. Это важно, потому что `gpt2giga` загружает `.env` через `load_dotenv()` без `override=True`: уже существующая переменная окружения имеет приоритет над значением из файла. Proxy запускается с явным `--env-path .env`, а Mastra читает собственный `.env`; так оба сервиса используют проверенные лаунчером локальные значения, не меняя глобальные переменные Windows.

## Native GigaChat API v2

Версия `0.3.3a1` — предварительный релиз. Она добавляет отдельные маршруты GigaChat v2 и native operations. Существующий OpenAI-compatible `/v1` остаётся отдельным legacy-маршрутом; не переключайте `GPT2GIGA_GIGACHAT_API_MODE` глобально на `v2`, пока не завершены регрессионные проверки.

Встроенные инструменты GigaChat передаются upstream только через Chat Completions v2: `web_search`, `url_content_extraction`, `code_interpreter`, `image_generate`, `model_3d_generate`. Их фактическая доступность зависит от выбранной модели и прав аккаунта. `/v2/images/generations` поддерживает только один результат `b64_json`; редактирование, маски, вариации и произвольные размеры этим маршрутом не обещаются.

См. [матрицу возможностей Cosmos](../docs/GIGACHAT_V2_CAPABILITIES.md).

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
