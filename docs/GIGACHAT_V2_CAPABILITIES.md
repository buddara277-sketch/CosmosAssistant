# Возможности GigaChat в CosmosAssistant

## Архитектурное правило

- Основной диалог Cosmos остаётся на локальном OpenAI-compatible маршруте `/v1`.
- Нативные операции вызываются отдельно через `/v2`; включение v2 не меняет базовый URL основного агента.
- Proxy закреплён на предварительном `gpt2giga==0.3.3a1`. Это осознанный экспериментальный pin, не стабильный релиз.
- При отказе native endpoint обычный чат должен продолжать работать через `/v1`; ошибка отдельного инструмента записывается в журнал.
- Генерация изображения доступна как инструмент агента по явному запросу пользователя. Один запрос создаёт одно изображение (PNG/JPEG/WebP по фактическому формату), сохраняет его в `cosmos-mastra-bridge-integration/workspace/gigachat-images` и возвращает превью в чат.

## Матрица возможностей

| Возможность | GigaChat API v2 / SDK | Cosmos в этой ветке | Условия и ограничения |
|---|---|---|---|
| Обычный чат | Да | Да, через существующий `/v1` | Резервный основной канал |
| Пользовательские function tools | Да | Да, локальные инструменты Mastra → Windows Bridge | Исполнение остаётся на стороне Cosmos |
| Web search | Native `web_search` | Подключён как `gigachat_web_search` через отдельный v2 вызов | Доступ зависит от модели/аккаунта; результаты проверять по источникам |
| Извлечение URL | Native `url_content_extraction` | Подключено как `gigachat_extract_url` через отдельный v2 вызов | Только публичные HTTP/HTTPS URL; внутренние хосты отклоняются |
| Code interpreter | Native `code_interpreter` | Подключён как `gigachat_code_interpreter` через отдельный v2 вызов | Доступ зависит от модели/аккаунта; не является локальным shell |
| Генерация изображений | Native `image_generate`; также отдельный маршрут `/v2/images/generations` | Подключён инструмент `gigachat_image_generate` | Один результат, `b64_json`; результат сохраняется и показывается в чате |
| Генерация 3D | Native `model_3d_generate` | Пока не включена | Требует отдельного формата артефакта, сохранения и UI-просмотра |
| Проверка схемы функций | Native utility route | Подключена как `gigachat_validate_function` | Возвращает замечания валидации; не исполняет функцию |
| Загрузка/чтение файлов | SDK/API files | Локальные DOCX/XLSX и Bridge-файлы | Это не эквивалент provider-native file search |
| Подсчёт токенов | Native utility route | Подключён как `gigachat_count_tokens` | Считает текстовый ввод, не полную мультимодальную стоимость |
| Проверка AI-текста | Native utility route | Подключена как `gigachat_ai_text_check` | Только вероятностная оценка русского текста, не доказательство авторства |
| Баланс | Native utility route | Подключён как `gigachat_get_balance` по явному запросу | У ряда типов аккаунтов endpoint недоступен |
| Vision / изображения во входе | Поддержка вложений и Vision в SDK/API | Существующие локальные инструменты проверяются отдельно | Лимиты и форматы зависят от API |

## Встроенные инструменты и несовместимости

Подтверждённый каталог SDK для GigaChat v2: `web_search`, `url_content_extraction`, `code_interpreter`, `image_generate`, `model_3d_generate`. Их наличие в SDK не означает, что каждая функция доступна каждому аккаунту или модели.

Не следует заявлять о нативной поддержке GigaChat для OpenAI `computer`, `file_search`, `shell`, `mcp`, `tool_search` или Anthropic/Gemini-specific функций без эквивалентного поля SDK. Локальное управление Edge/Windows в Cosmos — отдельные Bridge-инструменты, не provider-native GigaChat tools.

## Проверка после установки

1. Убедиться, что Proxy сообщает установленную версию `gpt2giga 0.3.3a1`.
2. Проверить `GET http://127.0.0.1:8090/v1/models` — основной маршрут не должен быть затронут.
3. В Cosmos попросить создать тестовую иллюстрацию. Ожидается изображение в сообщении и файл в `workspace/gigachat-images`.
4. Проверить ошибку при отсутствии доступа к генерации: она должна появиться в журнале, не ломая чат.
5. Проверить `gigachat_web_search`, `gigachat_extract_url` и `gigachat_code_interpreter` на аккаунте пользователя; при отказе провайдера журнал должен сохранить код и текст ошибки, а `/v1`-чат — остаться доступным.
6. Проверить native utility routes: token count, function validation, AI text check и balance (последний может быть недоступен для обычного pay-as-you-go аккаунта).
7. 3D пока не подключать к UI: сначала требуется доказать формат возвращаемого артефакта, скачать файл и добавить безопасный просмотр.

## Источники

- [gpt2giga releases](https://github.com/ai-forever/gpt2giga/releases)
- [gpt2giga built-in tools](https://ai-forever.github.io/gpt2giga/builtin-tools/)
- [gpt2giga native utilities](https://ai-forever.github.io/gpt2giga/native-utilities/)
- [GigaChat API documentation](https://developers.sber.ru/docs/ru/gigachat/api/overview)
