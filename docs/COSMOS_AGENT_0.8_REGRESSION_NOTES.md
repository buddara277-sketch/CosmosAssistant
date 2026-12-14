# CosmosAssistant 0.8 — regression notes

Branch: `cosmos-agent-0.8`

## Changes in this regression package

### Edge / CDP session handling
- If CDP already exposes browser tabs, `open_website` navigates an existing tab.
- If navigation in an already-connected session cannot be confirmed, the Bridge returns a diagnostic error and does not launch another Edge profile/window.
- After a fresh primary launch fails, if CDP is reachable and has tabs, the Bridge attempts to reuse that session before considering recovery.
- The persistent recovery profile is used only when CDP is unavailable or has no page targets. Recovery does not create a fresh random profile on every attempt.
- No ordinary Edge process is force-terminated.

### Tool retry protection
- Three identical consecutive failures still stop the current task path.
- Five failures from the same tool in one task stop execution even when error codes differ.
- Eight total tool failures in one task stop execution across tools.
- The guard state is retained when a task resumes after confirmation or a tool-budget continuation.
- The final model call receives the stop reason and must report confirmed work and failures without retrying the blocked path.

### Image generation, editing and saving

- A follow-up edit request automatically reuses the latest generated image retained in the current chat, instead of silently switching to text-to-image generation.
- Natural edit instructions (for example, make the scene cozier or turn a lounger toward the sea) route attached images to the OpenAI Images edit workflow.
- If no source image is available, the UI asks the user to attach one; it does not silently regenerate a different image.
- OpenAI edit failures are logged with request/provider stage, HTTP status, request ID, error code, and message when available.
- Every successful generated image is automatically copied to the user's `Downloads` folder.
- JPEG is the default output format. PNG is used only when the user's latest image request explicitly asks for PNG.
- The Bridge exposes `Downloads` as an allowed workspace root and the Quick Access panel has a dedicated **Открыть «Загрузки»** button.
- PNG/JPEG conversion is verified by file signature and size; transparent PNG backgrounds are composited onto white when converting to JPEG.
- Automatic-save success/failure and the final path are recorded in the journal and returned to the chat.

### File-operation summary and spreadsheet instruction
- Directory listings and document reads are included in file-operation counters.
- Successful document reads count as verified read operations.
- Spreadsheet instructions require an `ИТОГО` row to be included in the initial `sheet.rows` payload when requested.

## Regression coverage
The automated Node regression suite covers:
- cumulative retry limits with alternating error codes;
- repeated identical error handling;
- prevention of duplicate Edge profile launches when a CDP session is already present;
- persistent recovery-profile selection;
- current-session-only image selection and provider metadata forwarding;
- file listing/read counters and spreadsheet total-row instruction.

GitHub Actions also runs the Windows Office script validation job. Passing CI does not replace testing against the user's installed Edge session, GigaChat account, or Windows filesystem.

## Manual acceptance tests

1. **Existing authenticated Edge session:** with the intended Edge profile already connected to CDP, ask CosmosAssistant to open VK. Confirm the same browser session/tab is reused, the page URL is read back, and no second Edge window/profile is launched.
2. **CDP unavailable:** with no CDP listener, request a public page. Confirm no more than one primary attempt and one persistent recovery attempt are made; a new recovery profile must not be created for each retry.
3. **Retry guard:** request read-only listings of five distinct nonexistent folders using `list_directory`. Confirm the task stops after five failures from that tool, even if the underlying error codes differ, and that later queued calls are marked blocked without being executed.
4. **Image generation and save:** using GigaChat, generate a new image and save it with `sourceName: "latest"`. Confirm provider response metadata, internal image verification, target copy, PNG/JPEG signature, and file size in the journal.
5. **Spreadsheet totals:** create an XLSX with an explicit final `ИТОГО` row in the initial data. Read the workbook back and verify the row and all totals.

## Important limits
- CI verifies syntax, regression tests, and Windows Office script checks; it does not operate the user's local Edge process.
- The user must verify authenticated VK behavior and actual image generation/save on their Windows machine.
- Do not claim a browser navigation, image generation, file save, or playback succeeded without the corresponding tool result and independent state check.


## GigaChat function state and Edge CDP endpoint regression (13.12.2026)

- GigaChat legacy function calling: `functions_state_id` is extracted from the latest assistant transcript message and serialized at the request-envelope level only. Normalized `messages[]` entries never contain this field. Request diagnostics include payload keys, state-field presence, function names, message count, byte count and SHA-256; they do not include the state value or message content.
- Edge CDP: the bridge reads the actual port written to `DevToolsActivePort` instead of requiring 9222. The endpoint remains restricted to `127.0.0.1` and a validated `/devtools/browser/...` path. Attach order is active session, selected profile, then (only in Cosmos profile mode) an existing personal Edge session whose DevTools port is live.
- Missing/invalid endpoint-file errors retain `EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE` / `EDGE_DEVTOOLS_ENDPOINT_INVALID`. Only a failed Puppeteer connection is wrapped, with the original error code retained when present. `edgeTargets` no longer replaces all failures with `EDGE_CONNECTION_TIMEOUT`.
- Exact refusal phrase search found no hard-coded match in `server.js` or `index.html`. The no-tool-call condition should therefore be diagnosed from the request summary and the actual model context rather than treated as a Bridge-generated status.
- `openxml.test.js` already verifies DOCX and XLSX creation plus read-back without Microsoft Word/Excel. Windows filesystem and external-editor acceptance remain separate manual checks.

## Manual acceptance after CI

1. Run a GigaChat request that invokes a local function and verify the second provider request has top-level `functions_state_id`, no occurrence of that key inside any `messages[]` item, and a valid response.
2. With the Cosmos profile selected and a personal Edge instance already exposing CDP, verify the fallback attaches to the existing session only when its `DevToolsActivePort` port is listening; confirm the Journal identifies the source.
3. With no DevTools file, verify the error remains `EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE` rather than a generic timeout.
4. Run “Открой ВК и включи Кукушку”; verify tab URL/title, media element state (`paused` / `currentTime`) and `verified` playback result. Do not treat model prose alone as proof.


## CI result for the GigaChat / Edge CDP regression

- Verified HEAD: `4a973cded780b14b3a24c088d7df2860a888a93c`.
- GitHub Actions run `49117139514`: `node-check` success; `npm test` **133/133 passed, 0 failed**; `windows-office-script-check` success.
- Additional run `49117139542`: `bridge-syntax` success.
- These results validate syntax and automated regression tests only. A live GigaChat function-call replay, attachment to the user's running Edge session, page read-back and VK media playback still require Windows E2E acceptance.


## Дополнение 14.12.2026 — DNS fail-fast и начальная вкладка Edge

Диагностика Windows: `example.com` не разрешался через системный DNS и Google DNS по UDP, но успешно разрешался через Google DNS по TCP; `vk.ru` разрешался. Это указывает на проблему UDP DNS-пути/обработки отдельных запросов, но само по себе не доказывает блокировку со стороны провайдера.

Изменения на `cosmos-agent-0.8-edge-fix`:
- DNS resolver использует системный `dns.lookup` без дополнительных A/AAAA fallback-запросов после терминальной ошибки.
- `ENOTFOUND`, `ENODATA`, `EAI_FAIL` завершаются сразу; только `EAI_AGAIN` получает одну повторную попытку с паузой 250 мс.
- Один lookup ограничен тайм-аутом 5 секунд.
- Успешные DNS-ответы кэшируются по hostname на 90 секунд; терминальные отрицательные результаты — на 5 секунд, чтобы повторные инструменты в рамках одного поручения не создавали новый запрос к тому же сломанному домену.
- Ошибка Bridge сохраняет исходный native DNS code в `details.nativeCode` и классификации журнала.
- `edgeTargets()` назначает первую управляемую страницу активной, включая начальную `about:blank`.
- `openBrowserUrl()` и `activeSiteTarget("current")` могут переиспользовать `about:blank`; удалено требование вручную запускать Edge кнопкой Cosmos Assistant.
- Системный протокол планирования требует сначала успешно выполнить `open_website`, и только затем читать страницу через `read_browser_page`.

Добавлены регрессионные проверки кэша, отрицательного кэша, fail-fast для терминальных DNS-кодов, единственного retry для `EAI_AGAIN`, DNS timeout, выбора `about:blank` и последовательности открытия/чтения страницы.


## Дополнение 14.12.2026 — чтение DOM и ограничение повторов

Живой тест в Windows подтвердил успешную навигацию на `https://example.org/` дважды в одной вкладке Cosmos Edge (`readyState=complete`, `reusedTab=true`), но чтение страницы завершилось ошибкой после 10 секунд; последующие вызовы `wait_browser_page` повторяли тот же путь чтения.

Изменения на `cosmos-agent-0.8-edge-fix`:
- DOM reader использует `innerText`, а при пустом результате — `textContent`; короткий непустой текст больше не отбрасывается по порогу 30 символов.
- Ожидание чтения ограничено 5 секундами с короткими проверками DOM.
- При отсутствии текста возвращается код `BROWSER_PAGE_TEXT_EMPTY` и диагностические метаданные: URL, заголовок, readyState, наличие body и длины innerText/textContent/document text.
- `wait_browser_page` теперь самостоятельно ожидает текст DOM и возвращает `pageReady`; он больше не вызывает повторно полный read-функционал и не маскирует ту же ошибку.
- Терминальная `DNS_RESOLUTION_FAILED` блокирует повторные идентичные попытки сразу.
- Для `BROWSER_PAGE_TEXT_EMPTY` допускается одно ожидание; второе неудачное чтение блокирует дальнейшие повторы в рамках задания.
- Системный протокол GigaChat явно ограничивает восстановление одной попыткой ожидания.

Регрессионные тесты покрывают fallback `textContent`, короткие страницы, диагностические данные, отсутствие рекурсивного чтения в wait-инструменте и блокировку повторных терминальных ошибок.

CI остаётся обязательной проверкой. Успешная навигация подтверждена ручным тестом пользователя; чтение DOM и фактический вывод текста ещё требуют повторной проверки на Windows.
