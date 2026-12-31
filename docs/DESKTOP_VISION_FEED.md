# CosmosAssistant: continuous desktop vision feed

## Data path

1. Windows Bridge captures desktop JPEG frames continuously and filters unchanged frames by SHA-256.
2. The authenticated `/api/vision/stream` endpoint publishes changed frames over Server-Sent Events (SSE).
3. Mastra maintains a reconnecting SSE client and keeps the newest fresh frame in memory.
4. `wait_for_desktop_change` waits for a frame sequence newer than the caller's last sequence.
5. `inspect_desktop_screen` uploads the latest fresh JPEG to GigaChat Vision for visual analysis.
6. Mouse and keyboard actions remain separate Bridge tools. The agent must inspect a fresh frame after an action and verify the visible result.

## Important boundary

The screen feed is continuous on the local Bridge-to-Mastra path, but GigaChat does not receive live video frames inside an already-running generation. Visual analysis is requested at agent decision points. This is not full-duplex real-time video inference.

## Runtime controls

- SSE endpoint: `GET /api/vision/stream` (Bearer token required)
- Observer tool: `wait_for_desktop_change`
- Visual analysis tool: `inspect_desktop_screen`
- Maximum wait per call: 15 seconds
- Fresh-frame age limit: 6 seconds
- Reconnect delay: 1.5 seconds

Voice input and task interruption are intentionally outside this milestone.
