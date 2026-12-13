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
