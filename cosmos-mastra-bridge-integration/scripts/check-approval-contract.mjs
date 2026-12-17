import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const mastra = await readFile(new URL("../scripts/mastra-http.mjs", import.meta.url), "utf8");
const bridge = await readFile(new URL("../../windows-bridge/server.js", import.meta.url), "utf8");

const requiredTools = [
  "search_internet",
  "fetch_web_page",
  "read_browser_page",
  "click_browser_ref",
  "create_spreadsheet",
  "send_telegram_message",
  "upload_browser_file"
];

for (const name of requiredTools) {
  assert.match(bridge, new RegExp('name: "' + name + '"'), `Bridge catalog is missing ${name}`);
}

assert.match(mastra, /GET.*\/api\/agent\/tools|bridge\("\/api\/agent\/tools"\)/s);
assert.match(mastra, /\/api\/agent\/tools\/execute/);
assert.match(mastra, /requireToolApproval:\(\{toolName,args\}\)=>needsApproval\(toolName,args\)/);
assert.match(mastra, /approveToolCallGenerate/);
assert.match(mastra, /declineToolCallGenerate/);
assert.match(mastra, /orchestrated:true,approvedByOrchestrator/);
assert.match(mastra, /BRIDGE_CONFIRMATION_REQUIRED/);

assert.match(bridge, /const ORCHESTRATOR_APPROVAL_TOOLS = new Set\(/);
assert.match(bridge, /options\.approvedByOrchestrator === true/);
assert.match(bridge, /options\.orchestrated === true/);
assert.match(bridge, /registerPendingConfirmation\(name, args/);
assert.match(bridge, /orchestrated: body\.orchestrated === true/);
assert.match(bridge, /approvedByOrchestrator: body\.approvedByOrchestrator === true/);

console.log("Approval and tool-bridge compatibility contract: OK");
