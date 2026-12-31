import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const uia = readFileSync(new URL("../browser-uia.ps1", import.meta.url), "utf8");
const vision = readFileSync(new URL("../vision-runtime.js", import.meta.url), "utf8");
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


test("Bridge log diagnostics are bounded, read-only, and redact secrets", () => {
  assert.match(bridge, /name: "get_bridge_log"/);
  assert.match(bridge, /name === "get_bridge_log"\) return await getBridgeLog\(args\)/);
  assert.match(bridge, /async function getBridgeLog\(args=\{\}\)/);
  assert.match(bridge, /Math\.min\(200/);
  assert.match(bridge, /1024\*1024/);
  assert.match(bridge, /Токен доступа/);
  assert.match(bridge, /\[REDACTED\]/);
  assert.match(mastra, /get_bridge_log с lines=80 и stream="both"/);
});
\ntest("native GigaChat v2 capabilities are registered separately from Bridge tools", () => {
  for (const name of ["gigachat_web_search", "gigachat_extract_url", "gigachat_code_interpreter", "gigachat_image_generate"]) {
    assert.ok(mastra.includes(name), "Missing native GigaChat capability: " + name);
  }
  assert.match(mastra, /V2_URL\+"\/chat\/completions"/);
  assert.match(mastra, /V2_URL\+"\/images\/generations"/);
});

test("browser page reading and interaction use the existing Edge window through UIA", () => {
  const catalogStart = bridge.indexOf("const LOCAL_FUNCTIONS = [");
  const catalogEnd = bridge.indexOf("\n];", catalogStart);
  const catalog = bridge.slice(catalogStart, catalogEnd);
  for (const name of ["read_browser_page", "get_browser_tabs", "switch_browser_tab", "get_browser_controls",
    "click_browser_control", "type_browser_control", "press_browser_key_uia", "scroll_browser_control",
    "open_default_browser_url"]) {
    assert.ok(catalog.includes('name: "' + name + '"'), "Missing UIA/Edge tool: " + name);
  }

  const disabledStart = bridge.indexOf("const LIVE_VISION_DISABLED_TOOLS");
  const disabledEnd = bridge.indexOf("]);", disabledStart);
  const disabled = bridge.slice(disabledStart, disabledEnd);
  assert.doesNotMatch(disabled, /"read_browser_page"/, "UIA page reader must be available");
  assert.match(bridge, /if \(name === "read_browser_page"\) return await browserUia\.run\("read_page", args\)/);
  assert.match(bridge, /if \(name === "get_browser_controls"\) return await browserUia\.run\("snapshot", args\)/);
  assert.match(bridge, /if \(name === "open_default_browser_url"\)[\s\S]*?launchDetached\(executable, \[targetUrl\]\)/);
});

test("UIA page reader returns available text and the snapshot query matches any accessible field", () => {
  assert.match(uia, /'read_page'\s*\{/);
  assert.match(uia, /TextPattern/);
  assert.match(uia, /mode='uia'/);
  assert.match(uia, /UIA_PAGE_TEXT_UNAVAILABLE/);
  assert.match(uia, /\(\$name\+" "\+\$aid\+" "\+\$help\+" "\+\$val\)\.IndexOf\(\$q/);
  assert.match(uia, /\$type -eq \("ControlType\."\+\[string\]\$_\)/);
  assert.match(uia, /\$rid -eq \$runtimeId/);
});

test("Mastra invalidates duplicate signatures after every UIA browser mutation", () => {
  const declaration = mastra.match(/const browserMutationTools=new Set\(\[([^\]]+)\]\)/);
  assert.ok(declaration, "browserMutationTools set must be present");
  for (const name of ["switch_browser_tab", "click_browser_control", "type_browser_control",
    "press_browser_key_uia", "scroll_browser_control", "desktop_action", "open_default_browser_url"]) {
    assert.ok(declaration[1].includes('"' + name + '"'), "Missing browser mutation: " + name);
  }
});

test("Mastra tool budget is reserved consistently and duplicate retries do not consume it", () => {
  assert.match(mastra, /function reserveToolCall\(task\)\{if\(!task\|\|task\.calls>=MAX_CALLS\)return false;task\.calls\+\+;return true\}/);
  assert.equal((mastra.match(/activeTask\.calls\+\+/g) || []).length, 0, "Tool calls must use the common budget guard");
  assert.ok((mastra.match(/reserveToolCall\(activeTask\)/g) || []).length >= 5, "Expected budget checks for Bridge, confirmation, image, native and utility tools");
  assert.match(mastra, /const repeated=activeTask\.duplicateCalls>=2/);
  assert.doesNotMatch(mastra, /activeTask\.calls=MAX_CALLS/, "Duplicate loops must not fake-exhaust the tool budget");
});

test("vision capture can restart after stop and exposes a bounded first-frame wait", () => {
  assert.match(vision, /function startCapture\(\)\{\s*if\(process\.platform!==\"win32\"\|\|captureProcess\)return status\(\);\s*if\(restartTimer\)clearTimeout\(restartTimer\);restartTimer=null;stopping=false;/);
  assert.match(vision, /async function waitForFrame\(timeoutMs=5000\)/);
  assert.match(vision, /Math\.min\(15000,Number\(timeoutMs\)\|\|5000\)/);
  assert.match(vision, /module\.exports=\{setFrame,getFrame,waitForFrame,clearFrame,status,startCapture,stopCapture,subscribeFrames,performDesktopAction\}/);
});

test("GigaChat images are always normalized to JPEG and saved under Downloads", () => {
  const imageJpeg = readFileSync(new URL("../../cosmos-mastra-bridge-integration/scripts/image-jpeg.mjs", import.meta.url), "utf8");
  assert.match(mastra, /body:JSON\.stringify\(\{model:"gpt-image-1",prompt,n:1,response_format:"b64_json"\}\)/);
  assert.doesNotMatch(mastra, /output_format:/);
  assert.match(mastra, /const bytes=await ensureJpeg\(sourceBytes\)/);
  assert.match(mastra, /const mimeType="image\/jpeg",extension="jpg"/);
  assert.match(mastra, /path\.join\(OUTPUT_DIR,"gigachat-images"\)/);
  assert.match(mastra, /createHash\("sha256"\)\.update\(bytes\)\.digest\("hex"\)/);
  assert.match(mastra, /flag:"wx"/);
  assert.match(imageJpeg, /image\/jpeg/);
  assert.match(imageJpeg, /EncoderParameter/);
  assert.match(imageJpeg, /JPEG_CONVERSION_PLATFORM_UNSUPPORTED/);
});

test("agent instructions use the available UIA tool names and do not direct the model to CDP tools", () => {
  const start = mastra.indexOf("const instructions=");
  const end = mastra.indexOf("const instance=new Agent", start);
  assert.ok(start >= 0 && end > start, "Agent instructions must be present");
  const instructions = mastra.slice(start, end);
  for (const name of ["read_browser_page", "get_browser_controls", "click_browser_control",
    "type_browser_control", "press_browser_key_uia", "scroll_browser_control"]) {
    assert.ok(instructions.includes(name), "Agent instructions must mention " + name);
  }
  for (const stale of ["get_browser_snapshot", "type_browser_ref", "type_browser_text"]) {
    assert.ok(!instructions.includes(stale), "Agent instructions still mention unavailable legacy tool " + stale);
  }
  assert.match(instructions, /Не открывай edge:\/\/inspect/);
});

test("open_website uses ordinary Edge Default without CDP or Remote Debugging", () => {
  const start = bridge.indexOf("async function openBrowserSite(input)");
  const end = bridge.indexOf("\n\nasync function readEdgeDevToolsPort", start);
  assert.ok(start >= 0 && end > start, "openBrowserSite must be present");
  const implementation = bridge.slice(start, end);
  for (const expected of [
    "assertPublicBrowserUrl(input)",
    "findEdgeExecutable()",
    "launchDetached(executable, [targetUrl])",
    'accessMode: "no-cdp"'
  ]) assert.ok(implementation.includes(expected), "Missing no-CDP opening behavior: " + expected);
  for (const forbidden of ["edgeTargets", "edgeEvaluate", "DevToolsActivePort", "edge://inspect", "EDGE_REMOTE_DEBUGGING_SETUP_REQUIRED"]) {
    assert.ok(!implementation.includes(forbidden), "openBrowserSite must not depend on " + forbidden);
  }

  const catalogStart = bridge.indexOf("const LOCAL_FUNCTIONS = [");
  const catalogEnd = bridge.indexOf("\n];", catalogStart);
  const openTool = bridge.slice(catalogStart, catalogEnd).split("\n").find(line => line.includes('name: "open_website"'));
  assert.ok(openTool, "open_website must remain advertised");
  assert.ok(openTool.includes("обычном профиле Microsoft Edge (Default)"));
  assert.ok(openTool.includes("без DevTools/CDP и без Remote Debugging"));
  assert.ok(!openTool.includes("переиспользуй активную вкладку"));
  assert.ok(!bridge.includes('debuggingSetupUrl: "edge://inspect"'));
});


test("Edge and desktop UIA tools have explicit non-overlapping window scopes", () => {
  const browserTool = bridge.split("\n").find(line => line.includes('name: "get_browser_controls"'));
  const desktopTool = bridge.split("\n").find(line => line.includes('name: "get_desktop_controls"'));
  assert.ok(browserTool && browserTool.includes("ТОЛЬКО") && browserTool.includes("Microsoft Edge"));
  assert.ok(browserTool.includes("get_desktop_windows") && browserTool.includes("get_desktop_controls"));
  assert.ok(desktopTool && desktopTool.includes("Блокнот") && desktopTool.includes("Не вызывай get_browser_controls"));
  assert.match(mastra, /для открытия обычного публичного сайта вызывай open_website/);
  assert.match(mastra, /get_browser_controls для них запрещён/);
  assert.match(mastra, /только просит открыть приложение.*open_application один раз и заверши задачу/);
});

test("Mastra treats explicit awaiting-confirmation statuses as pending, not tool failures", () => {
  assert.match(mastra, /\["AWAITING_CONFIRMATION","CONFIRMATION_REQUIRED"\]/);
  assert.match(mastra, /confirmationRequired:true,status:"awaiting_confirmation"/);
  assert.match(mastra, /confirmationId:d\.confirmationId\|\|null/);
  assert.match(mastra, /Статус awaiting_confirmation \/ confirmationRequired \/ AWAITING_CONFIRMATION означает/);
});

test("Mastra aborts after two failures of the same tool regardless of changed arguments or error codes", () => {
  assert.match(mastra, /function noteToolFailure\(task,tool,code,message\)/);
  assert.match(mastra, /task\.toolFailureCounts\[key\]=count/);
  assert.match(mastra, /return count>=2/);
  assert.match(mastra, /function clearToolFailureStreak\(task,tool\)/);
  assert.match(mastra, /code:"AGENT_TOOL_ABORT"/);
  assert.match(mastra, /двух отказов одного инструмента \(аргументы и коды ошибок могли отличаться/);
});


test("browser window identity and runtime fingerprints are passed through Mastra diagnostics", () => {
  assert.match(mastra, /windowHwnd и processId выбранного окна/);
  assert.match(mastra, /bridgeRuntime:runtimeStatus\.runtime/);
  assert.match(mastra, /mastraRuntime:\{pid:process\.pid,entrypoint:import\.meta\.url/);
  assert.match(mastra, /runtime:status\.runtime\|\|null/);
});

test("desktop screenshot failures cannot trigger image generation as a substitute", () => {
  assert.match(mastra, /function isExplicitImageRequest\(prompt\)/);
  assert.match(mastra, /IMAGE_GENERATION_NOT_REQUESTED/);
  assert.match(mastra, /«сделай скриншот» не является запросом на генерацию/);
  assert.match(mastra, /проверяет и сохраняет его в Downloads как \.jpg, прикладывает сам снимок к ответу/);
  assert.match(mastra, /frameBytes\[0\]!==0xff\|\|frameBytes\[1\]!==0xd8\|\|frameBytes\[2\]!==0xff/);
  assert.match(mastra, /activeTask\.images\.push\(\{id:randomUUID\(\),fileName:frameName,mimeType:"image\/jpeg",dataUrl:frameDataUrl\}\)/);
  assert.match(mastra, /flag:"wx"/);
});

test("Notepad UIA routing failure is reported as an Edge-only tool limitation", () => {
  assert.match(mastra, /NO_MATCHING_WINDOW/);
  assert.match(mastra, /Этот инструмент работает только с окнами Microsoft Edge/);
  assert.match(mastra, /Для окон других приложений используй get_desktop_windows, затем get_desktop_controls/);
});
