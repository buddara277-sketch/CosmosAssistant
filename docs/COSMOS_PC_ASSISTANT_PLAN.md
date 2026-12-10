# Cosmos Assistant — Windows PC workflow plan

## Product goal

Cosmos Assistant is a voice-first desktop assistant. The user starts a session by pressing the assistant button and speaking. The Windows PC is the execution environment; the Android app remains an optional microphone/voice remote. No local language model is required.

## Primary workflow

1. User presses the desktop assistant button and speaks in Russian.
2. Speech is transcribed and sent to a configurable cloud reasoning provider.
3. The assistant selects a bounded workflow and asks for missing information only when necessary.
4. A Windows Bridge performs approved local actions and returns structured results.
5. The assistant reports progress and the final outcome in text and speech.

## Workflow A — vacancy search and applications

- Search the entire PC for the folder named "1", then read resumes and cover-letter source documents found there. The user has explicitly authorized PC-wide access, not a single-folder sandbox. The Bridge may enumerate and read files across all local fixed drives and user-accessible locations, subject to Windows account permissions.
- Treat the resume and cover letters as authoritative user-provided facts. Never invent work experience, qualifications, contact details, salary expectations, or legal status.
- Search approved job sources for stable remote roles matching the user's current filters: AI/content, marketplace operations/content, e-commerce assistant, data and operational assistant; no sales, cold calls, or mandatory phone work; no paid training, upfront fees, review/like schemes, or unverified intermediaries.
- Verify the employer and vacancy: legal/company identity where available, official site, duties, pay structure, employment type, reviews, and scam indicators.
- Deduplicate vacancies and track status (found, rejected with reason, prepared, awaiting approval, submitted, response received).
- Prepare a tailored cover letter using only verified resume facts.
- Before any application is finally submitted, show the employer, vacancy, application text, resume filename, cover letter, and destination site for user approval. Do not submit to suspicious or unverifiable employers.
- Never send passport, bank, payment, or other sensitive documents as part of an application unless the user separately and explicitly authorizes that specific disclosure.

## Workflow B — GitHub, ChatGPT, and Alice handoff

- Open the user's authenticated browser sessions for GitHub and ChatGPT; do not request or store passwords.
- Inspect the selected GitHub workflow/build run and its artifacts/downloads. Verify completion status and report the run, branch, commit, and artifact.
- Only when the relevant build is complete, prepare a concise status message for the selected ChatGPT conversation.
- Present the message and the intended ChatGPT conversation before sending it. Sending a message to an external chat is an explicit user-confirmed action.
- Read ChatGPT's reply and prepare a handoff to Yandex Alice. Confirm the target Alice conversation/device and the outgoing text before sending.
- Relay Alice's response to the user. If Alice does not expose a supported interface, report that limitation rather than simulating delivery.

## Windows Bridge

- Runs on Windows 11 as a lightweight local process; no local LLM.
- Exposes a loopback-only local interface for desktop UI and a separately authenticated, encrypted pairing channel for remote clients.
- PC-wide access is enabled by explicit user choice: list/search/read files and inspect folders across local fixed drives and user-accessible locations, subject to the Windows account permissions. Start with read-only access. Writes, moves, renames, deletes, shell commands, browser actions, uploads, external messages, and application submissions remain separate capabilities with scoped execution and confirmation.
- Destructive or externally consequential actions (delete/overwrite, bulk move, shell commands that modify the system, publish/push code, upload files, send messages, and submit job applications) require a clear preview and user confirmation. Routine navigation, reading, and non-destructive inspection do not require repeated confirmation.
- No unrestricted PowerShell endpoint, no public unauthenticated listener, no hidden persistence, and no credential collection.
- Maintain an action log with timestamps, requested action, target, result, and approval reference.

## Cloud model and cost

- Keep the model provider behind a replaceable interface.
- Prefer an available free tier or existing user-authorized access where technically and contractually supported. Do not assume a ChatGPT web subscription is a programmable API.
- Keep provider keys out of the Android APK and source control. Store any key locally using Windows credential protection, or use a provider-supported sign-in flow.
- If no free provider is available for a requested capability, explain the limit before enabling paid usage.

## Implementation milestones

1. Windows Bridge skeleton, pairing, health check, and PC-wide read-only file search/listing.
2. Desktop push-to-talk UI and Russian speech input/output.
3. Cloud reasoning adapter and structured tool calls.
4. GitHub workflow/artifact inspection.
5. Resume folder indexing and vacancy search with review queue.
6. Browser-assisted application flow with per-application approval.
7. ChatGPT-to-Alice handoff with per-message confirmation.
8. Android remote-control integration, if still desired.

## Repository safety

- Develop on branch `cosmos-pc-bridge`; do not modify `main` directly.
- Keep the existing Android app and local Qwen implementation intact until the cloud engine is tested.
- Remove llama.cpp dependencies only in a later, separately reviewed change after confirming no remaining references.
