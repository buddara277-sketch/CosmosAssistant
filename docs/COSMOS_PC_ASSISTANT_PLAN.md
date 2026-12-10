# Cosmos Assistant — Windows PC workflow plan

## Product goal

Cosmos Assistant is a Russian-language, voice-first Windows desktop assistant. The PC is the execution environment; Android remains out of scope until the Windows version is satisfactory. No local LLM is required.

## Current implementation

- Branch: `cosmos-pc-bridge`; do not modify `main`.
- Windows Bridge binds only to `127.0.0.1`, authenticates requests with a random local token, and currently provides read-only file search/list/read.
- Desktop web panel includes provider selection, API key entry, model selection, chat, optional browser speech recognition, and PC file-search controls.
- Model adapter currently supports OpenRouter and SiliconFlow using OpenAI-compatible Chat Completions.
- API keys are held only in server process memory and are not written to files or source control. Restarting Bridge clears the key.
- First free test route: OpenRouter `openrouter/free`; the router selects from currently available free models and can filter for tool calling/vision when requested. Free plan currently has a 50-request/day and 20-request/minute limit.
- SiliconFlow is a second OpenAI-compatible provider. Its model list and available free quota must be checked in the account before use.
- Do not assume a provider or website is accessible from Russia; test actual registration and API requests from the user's network.
- The model chat is currently a test console, not an autonomous agent. It has no authority to execute model-requested tools yet.

## Target architecture

1. Browser/desktop UI captures typed or spoken Russian.
2. Replaceable model adapter calls the selected cloud provider.
3. Model may request only explicitly registered tools; Windows Bridge validates schemas and permissions.
4. Read-only inspection tools are enabled first. Writes, shell, browser actions, uploads, external messages, and job submissions remain separately scoped and require user confirmation.
5. The assistant reports tool results and final outcomes in text and speech.

## Model evaluation

Test the same prompts across OpenRouter free router, Chinese Qwen/DeepSeek/GLM/Kimi/MiniMax/Doubao candidates where currently available, and SiliconFlow models. Record:
- API availability from user's network and registration requirements;
- zero-cost quota and limits;
- Russian-language quality;
- tool-call validity and argument correctness;
- multi-step task completion;
- latency, errors, and token usage.

Do not label a model free merely because its chat website is free. Check API pricing and free quota separately. For Alibaba Model Studio, if used, enable Free Quota Only to prevent automatic paid usage after quota exhaustion.

## Main workflows

### Vacancy search and applications
- Search the entire PC for folder named `1`, read resume/cover-letter files, and use only verified user facts.
- Search approved job sources for stable remote roles matching current user filters; verify employers and avoid sales, cold calls, paid training, upfront fees, dubious intermediaries, and review/like schemes.
- Deduplicate and track vacancy status.
- Before submission, show employer, vacancy, text, resume filename, cover letter, and destination; require user approval.
- Never send sensitive identity, bank, or payment documents without separate explicit authorization.

### GitHub, ChatGPT, and Alice handoff
- Use authenticated browser sessions without collecting passwords or cookies.
- Inspect selected GitHub workflow/build run and artifacts.
- Prepare messages for ChatGPT/Alice; require confirmation before external sending.
- If Alice has no supported interface, report the limitation rather than simulate delivery.

## Safety and privacy

- No unrestricted shell or public unauthenticated listener.
- No credential collection, browser password extraction, or hidden persistence.
- Keep provider keys out of GitHub and Android APK.
- Log consequential actions and their approval references.
- The user explicitly authorized PC-wide read-only file search subject to Windows account permissions.
- Any write, delete, upload, publish/push, external message, or job application requires a clear preview and confirmation.

## Milestones

1. [x] Read-only Windows Bridge and local panel.
2. [x] Initial provider adapter and model test console (OpenRouter/SiliconFlow).
3. [ ] Verify provider registration/API access from user's network; compare Chinese model candidates.
4. [ ] Add structured tool calling with allowlisted read-only tools.
5. [ ] Add robust Russian speech input/output and desktop launcher.
6. [ ] GitHub workflow/artifact inspection.
7. [ ] Resume indexing and vacancy search with review queue.
8. [ ] Browser-assisted applications with per-application approval.
9. [ ] ChatGPT-to-Alice handoff with per-message confirmation.
10. [ ] Android remote-control integration only if requested later.
