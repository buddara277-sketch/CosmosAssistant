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
  assert.doesNotMatch(opener, /edgeTargets\(|DevToolsActivePort/i);
  const catalog = bridge.slice(bridge.indexOf("const LOCAL_FUNCTIONS = ["), bridge.indexOf("\n];", bridge.indexOf("const LOCAL_FUNCTIONS = [")));
  const openTool = catalog.match(/\{ name: "open_website", description: "([^"]+)"/);
  assert.ok(openTool, "open_website must remain registered");
  assert.match(openTool[1], /не требует CDP, Remote debugging, edge:\/\/inspect/i);
  assert.doesNotMatch(bridge, /debuggingSetupUrl:\s*"edge:\/\/inspect"/);
});


test("Edge page reader uses CDP, then live-window UIA, then public HTTP", () => {
  assert.match(bridge, /let lastOpenedBrowserUrl = null/);
  assert.match(bridge, /lastOpenedBrowserUrl = targetUrl/);
  const start = bridge.indexOf("async function readActiveBrowserPage(site) {");
  const end = bridge.indexOf("\nasync function scrollBrowserPage", start);
  assert.ok(start >= 0 && end > start, "readActiveBrowserPage must be present");
  const reader = bridge.slice(start, end);
  assert.match(reader, /EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE/);
  assert.match(reader, /EDGE_DEVTOOLS_ENDPOINT_INVALID/);
  assert.match(reader, /EDGE_CDP_UNAVAILABLE/);
  assert.match(reader, /fallbackUrl=lastOpenedBrowserUrl/);
  assert.ok(reader.indexOf("readEdgePageViaUIA(fallbackUrl)") < reader.indexOf("fetchWebPage(fallbackUrl)"),
    "UIA must read the live Edge tab before attempting an independent HTTP request");
  assert.match(reader, /fetchWebPage\(fallbackUrl\)/);
  assert.match(reader, /EDGE_PAGE_READ_NEEDS_URL/);
  assert.match(reader, /EDGE_PAGE_READ_FAILED/);
  assert.doesNotMatch(reader, /EDGE_HTTP_FALLBACK_FAILED/);
  assert.doesNotMatch(bridge, /Для управления обычным профилем Edge должен быть запущен с удалённой отладкой/);
  assert.match(mastra, /Никогда не предлагай edge:\/\/inspect, Remote debugging/);
});

test("browser tool descriptions distinguish HTTP reading from CDP-only interaction", () => {
  const catalogStart = bridge.indexOf("const LOCAL_FUNCTIONS = [");
  const catalogEnd = bridge.indexOf("\n];", catalogStart);
  const catalog = bridge.slice(catalogStart, catalogEnd);
  const readTool = catalog.match(/\{ name: "read_browser_page", description: "([^"]+)"/);
  const clickTool = catalog.match(/\{ name: "click_browser_element", description: "([^"]+)"/);
  assert.ok(readTool && /HTTP/.test(readTool[1]) && /CDP/.test(readTool[1]));
  assert.ok(clickTool && /CDP/.test(clickTool[1]));
  assert.match(bridge, /async function waitBrowserPage\(site,seconds\)[\s\S]*?return await readActiveBrowserPage/);
});


test("Edge UI Automation is isolated in the dedicated module and uses the existing Edge session", () => {
  const browserUia = readFileSync(new URL("../browser-uia.js", import.meta.url), "utf8");
  const browserUiaPs = readFileSync(new URL("../browser-uia.ps1", import.meta.url), "utf8");
  assert.match(bridge, /const browserUia = require\("\.\/browser-uia"\)/);
  assert.match(bridge, /browserUia\.run\("list_tabs"/);
  assert.match(bridge, /browserUia\.run\("snapshot"/);
  assert.match(bridge, /browserUia\.run\("click"/);
  assert.match(browserUia, /-STA/);
  assert.match(browserUia, /browser-uia\.ps1/);
  assert.match(browserUiaPs, /UIAutomationClient/);
  assert.match(browserUiaPs, /GetForegroundWindow/);
  assert.match(browserUiaPs, /Get-Process -Name msedge/);
});

test("public HTTP reader validates public destinations, limits response size, and extracts static HTML", () => {
  assert.match(bridge, /async function requestPublicPage\(input, redirects = 0\)/);
  assert.match(bridge, /dns\.lookup\(host, \{ all: true, verbatim: true \}\)/);
  assert.match(bridge, /addresses\.some\(item => !isPublicIp\(item\.address\)\)/);
  assert.match(bridge, /Mozilla\/5\.0 \(compatible; CosmosAssistant\/0\.7\.6\)/);
  assert.match(bridge, /redirects > 5/);
  assert.match(bridge, /bytes > 1024 \* 1024/);
  assert.match(bridge, /async function fetchWebPage\(input\)/);
  assert.match(bridge, /Текст публичной страницы извлечён без запуска JavaScript/);
});
