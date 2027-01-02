import process from "node:process";

const baseUrl = (process.env.COSMOS_GIGACHAT_BASE_URL || "http://127.0.0.1:8090/v2").replace(/\/$/, "");
const apiKey = process.env.GPT2GIGA_API_KEY || "";
const model = process.env.COSMOS_GIGACHAT_MODEL || "GigaChat-3-Ultra";

if (!apiKey) {
  console.error("Missing GPT2GIGA_API_KEY. Set the local proxy key; do not use or expose the upstream GigaChat credentials here.");
  process.exit(2);
}

async function chat(messages, tools, toolChoice) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      ...(tools ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
      stream: false,
      temperature: 0
    }),
    signal: AbortSignal.timeout(90000)
  });

  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch {
    throw new Error(`Proxy returned non-JSON HTTP ${response.status}: ${raw.slice(0, 1200)}`);
  }
  if (!response.ok) {
    throw new Error(`Proxy HTTP ${response.status}: ${JSON.stringify(data).slice(0, 1800)}`);
  }
  return data;
}

const tools = [{
  type: "function",
  function: {
    name: "cosmos_compatibility_probe",
    description: "Return the exact probe value supplied by the user. This is a local test function.",
    parameters: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
      additionalProperties: false
    }
  }
}];

const messages = [
  { role: "system", content: "You are running a protocol compatibility test. Call the supplied function exactly once with value equal to COSMOS_TOOL_LOOP_OK. Do not answer before calling it." },
  { role: "user", content: "Call the compatibility probe now." }
];

try {
  console.log(`Testing GigaChat tool round-trip: ${baseUrl} | model=${model}`);
  const first = await chat(messages, tools, "required");
  const assistant = first.choices?.[0]?.message;
  const calls = assistant?.tool_calls;

  if (!Array.isArray(calls) || calls.length === 0) {
    throw new Error("The model did not return tool_calls. Check model permissions, endpoint mode and tool support.");
  }

  const call = calls[0];
  const functionName = call.function?.name;
  if (functionName !== "cosmos_compatibility_probe") {
    throw new Error(`Unexpected tool name: ${String(functionName)}`);
  }

  let args;
  try { args = JSON.parse(call.function?.arguments || "{}"); } catch {
    throw new Error("The model returned invalid JSON function arguments.");
  }
  if (args.value !== "COSMOS_TOOL_LOOP_OK") {
    throw new Error(`Unexpected function argument: ${JSON.stringify(args)}`);
  }

  const hasStateId = calls.some(item => typeof item.tools_state_id === "string" && item.tools_state_id.length > 0)
    || typeof first.metadata?.gigachat_tool_state_id === "string";
  console.log(`First tool call: OK; tools_state_id: ${hasStateId ? "present" : "not exposed"}`);

  // Keep the assistant message untouched: in GigaChat v2 the opaque
  // tools_state_id extension must survive the tool-result continuation.
  messages.push(assistant);
  messages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({ result: "COSMOS_TOOL_LOOP_OK" })
  });

  const second = await chat(messages);
  const finalText = second.choices?.[0]?.message?.content;
  if (typeof finalText !== "string" || !finalText.trim()) {
    throw new Error("The second provider turn did not return a final text answer.");
  }

  console.log("Tool result continuation: OK");
  console.log("Final answer received: OK");
  console.log("PASS: proxy completed a two-turn local function/tool round-trip.");
  if (!hasStateId) {
    console.warn("WARNING: no tools_state_id was exposed. Do not treat this run as proof of GigaChat v2 state preservation.");
  }
} catch (error) {
  console.error("FAIL:", error?.message || String(error));
  process.exitCode = 1;
}
