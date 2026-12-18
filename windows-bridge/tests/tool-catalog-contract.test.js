import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const mastra = readFileSync(new URL("../../cosmos-mastra-bridge-integration/scripts/mastra-http.mjs", import.meta.url), "utf8");

test("every advertised Bridge tool has an executeLocalFunction dispatch branch", () => {
  const start = bridge.indexOf("const LOCAL_FUNCTIONS = [");
  const end = bridge.indexOf("\n];", start);
  assert.ok(start >= 0 && end > start, "LOCAL_FUNCTIONS catalog must be present");
  const catalog = bridge.slice(start, end);
  const names = [...catalog.matchAll(/\{ name: "([^"]+)"/g)].map(match => match[1]);
  assert.ok(names.length >= 25, "Expected the complete Windows tool catalog");
  assert.equal(new Set(names).size, names.length, "Tool names must be unique");

  const dispatchStart = bridge.indexOf("async function executeLocalFunction(");
  const dispatchEnd = bridge.indexOf("\nasync function requestProvider", dispatchStart);
  assert.ok(dispatchStart >= 0 && dispatchEnd > dispatchStart, "executeLocalFunction dispatcher must be present");
  const dispatcher = bridge.slice(dispatchStart, dispatchEnd);
  for (const name of names) {
    assert.ok(dispatcher.includes('name === "' + name + '"'), "Missing dispatcher for Bridge tool: " + name);
  }
});

test("Mastra loads the live Bridge catalog and creates a callable tool for every entry", () => {
  assert.match(mastra, /bridge\("\/api\/agent\/tools"\)/);
  assert.match(mastra, /Object\.fromEntries\(catalog\.map\(def=>\[def\.name,createTool/);
  assert.match(mastra, /bridge\("\/api\/agent\/tools\/execute"/);
  assert.match(mastra, /name:def\.name,args\}/);
  assert.match(mastra, /tools\.confirm_bridge_action=createTool\(/);
  assert.match(mastra, /requireApproval:true/);
});

test("native GigaChat v2 capabilities are registered separately from Bridge tools", () => {
  for (const name of ["gigachat_web_search", "gigachat_extract_url", "gigachat_code_interpreter", "gigachat_image_generate"]) {
    assert.ok(mastra.includes(name), "Missing native GigaChat capability: " + name);
  }
  assert.match(mastra, /V2_URL\+"\/chat\/completions"/);
  assert.match(mastra, /V2_URL\+"\/images\/generations"/);
});


test("ordinary Edge URL opening does not require CDP or Remote Debugging", () => {
  const start = bridge.indexOf("async function openBrowserSite(input) {");
  const end = bridge.indexOf("\n\nasync function readEdgeDevToolsPort()", start);
  assert.ok(start >= 0 && end > start, "openBrowserSite must be present");
  const opener = bridge.slice(start, end);
  assert.match(opener, /launchDetached\(edge, \[targetUrl\]\)/);
  assert.match(opener, /usesRemoteDebugging: false/);
  assert.equal(opener.includes("edge://inspect"), false);
  assert.doesNotMatch(opener, /edgeTargets\(|DevToolsActivePort|remote-debugging/i);
  const catalog = bridge.slice(bridge.indexOf("const LOCAL_FUNCTIONS = ["), bridge.indexOf("\n];", bridge.indexOf("const LOCAL_FUNCTIONS = [")));
  const openTool = catalog.match(/\{ name: "open_website", description: "([^"]+)"/);
  assert.ok(openTool, "open_website must remain registered");
  assert.match(openTool[1], /не требует CDP, Remote debugging, edge:\/\/inspect/i);
  assert.doesNotMatch(bridge, /debuggingSetupUrl:\s*"edge:\/\/inspect"/);
});
