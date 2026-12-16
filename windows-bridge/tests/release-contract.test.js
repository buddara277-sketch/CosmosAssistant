import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const bridge=readFileSync(new URL("../server.js",import.meta.url),"utf8");
const bridgePkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
const mastra=readFileSync(new URL("../../cosmos-mastra-bridge-integration/scripts/mastra-http.mjs",import.meta.url),"utf8");
const mastraPkg=JSON.parse(readFileSync(new URL("../../cosmos-mastra-bridge-integration/package.json",import.meta.url),"utf8"));
const launcher=readFileSync(new URL("../../scripts/start-cosmos.ps1",import.meta.url),"utf8");

test("filesystem guard resolves symlinks and junctions",()=>{
  assert.match(bridge,/function canonicalPathForContainment\(target\)/);
  assert.match(bridge,/fs\.realpathSync\.native\(candidate\)/);
  assert.match(bridge,/canonicalPathForContainment\(target\)/);
  assert.match(bridge,/canonicalPathForContainment\(root\)/);
});
test("Edge and Chrome are in the explicit app allowlist",()=>{
  assert.match(bridge,/\["notepad", "calculator", "explorer", "edge", "chrome", "word", "excel", "powerpoint"\]\.includes\(app\)/);
  assert.doesNotMatch(bridge,/Object\.hasOwn\(allowed, app\)/);
});
test("ordinary document and project writes remain approval-free",()=>{
  assert.match(bridge,/if \(name === "create_or_edit_document"\) return await createOrEditDocument/);
  assert.match(bridge,/if \(name === "create_spreadsheet"\) return await createSpreadsheet/);
  assert.match(bridge,/if \(name === "create_presentation"\) return await createPresentation/);
  assert.match(bridge,/if \(name === "write_project_file"\) return await writeProjectFile/);
  assert.doesNotMatch(mastra,/create_or_edit_document[^\n]*requireApproval/);
  assert.doesNotMatch(mastra,/create_spreadsheet[^\n]*requireApproval/);
  assert.doesNotMatch(mastra,/create_presentation[^\n]*requireApproval/);
});
test("Bridge owns one-time confirmation records and argument fingerprints",()=>{
  assert.match(bridge,/const pendingConfirmations = new Map\(\)/);
  assert.match(bridge,/const CONFIRMATION_TTL_MS = 3 \* 60 \* 1000/);
  assert.match(bridge,/function confirmationFingerprint\(name, args\)/);
  assert.match(bridge,/crypto\.createHash\("sha256"\)/);
  assert.match(bridge,/pendingConfirmations\.set\(id, \{ name, args: storedArgs, fingerprint, expiresAt \}\)/);
  assert.match(bridge,/function takePendingConfirmation\(id\)/);
  assert.match(bridge,/pendingConfirmations\.delete\(key\)/);
});
test("model cannot call confirmed click aliases or pass a Telegram confirmed flag",()=>{
  assert.doesNotMatch(bridge,/name: "click_browser_ref_confirmed"/);
  assert.doesNotMatch(bridge,/name: "click_browser_element_confirmed"/);
  assert.doesNotMatch(bridge,/name === "click_browser_ref_confirmed"/);
  assert.doesNotMatch(bridge,/name === "click_browser_element_confirmed"/);
  assert.doesNotMatch(bridge,/name: "confirm_bridge_action"/);
  assert.match(bridge,/name: "send_telegram_message"[^\n]*properties: \{ recipient: \{ type: "string" \}, text: \{ type: "string" \} \}/);
  assert.doesNotMatch(bridge,/name: "send_telegram_message"[^\n]*confirmed/);
});
test("Bridge exposes only stored confirmation-ID execution, never model-supplied action args",()=>{
  assert.match(bridge,/\/api\/agent\/confirmations\/execute/);
  assert.match(bridge,/const item = takePendingConfirmation\(id\)/);
  assert.match(bridge,/executeConfirmedAgentTool\(item\.name, item\.args\)/);
  assert.match(bridge,/\/api\/agent\/confirmations\/cancel/);
  assert.match(bridge,/confirmationFingerprint\(item\.name, item\.args\)/);
});
test("Enter in forms is gated by any visible action control, not button wording",()=>{
  assert.match(bridge,/if\(value==="Enter"&&confirmed!==true\)/);
  assert.match(bridge,/scope\.querySelectorAll\('button,input\[type=submit\],\[role=button\]'\)/);
  assert.match(bridge,/if\(criticalSubmit\)throw requireConfirmationError\("Enter/);
});
test("browser clicks request confirmation for critical send, purchase and delete actions",()=>{
  assert.match(bridge,/const criticalAction=/);
  assert.match(bridge,/if\(criticalAction&&!approved\)/);
  assert.match(bridge,/confirmationRequired:true/);
});
test("site controls require confirmation unless their label is explicitly read-only",()=>{
  assert.match(bridge,/async function setBrowserControl\(site,field,value,confirmed\)/);
  assert.match(bridge,/if\(!approved&&requiresApproval\)return \{ok:false,code:"CONFIRMATION_REQUIRED"/);
  assert.match(bridge,/setBrowserControl\(args\.site, args\.field, args\.value, context\.confirmed === true\)/);
});
test("Mastra approval is attached only to Bridge confirmation tool and shows stored operation details",()=>{
  assert.match(mastra,/tools\.confirm_bridge_action=createTool\(/);
  assert.match(mastra,/requireApproval:true/);
  assert.match(mastra,/\/api\/agent\/confirmations\/execute/);
  assert.match(mastra,/\/api\/agent\/confirmations\/"\+encodeURIComponent\(confirmationId\)/);
  assert.match(mastra,/const a=await approvalInfo\(result\)/);
  assert.match(mastra,/\/api\/agent\/confirmations\/cancel/);
  assert.doesNotMatch(mastra,/approvalTools/);
});
test("launcher safely detects an absent gpt2giga package and checks current component versions",()=>{
  assert.match(launcher,/function Get-InstalledGpt2Giga/);
  assert.match(launcher,/m\.distributions\(\)/);
  assert.match(launcher,/health\.bridge\.version -ne '0\.7\.13'/);
  assert.match(launcher,/health\.mastra\.version -ne '0\.1\.5'/);
  assert.equal(bridgePkg.version,"0.7.13");
  assert.match(bridge,/version: "0\.7\.13"/);
  assert.equal(mastraPkg.version,"0.1.5");
  assert.match(mastra,/APP_VERSION="0.1.5"/);
});


test("Mastra routes chat completions explicitly and separates router IDs from GigaChat v2 model IDs",()=>{
  assert.match(mastra,/model:\{id:modelId,url:MODEL_URL,apiKey:API_KEY,api:"chat"\}/);
  assert.match(mastra,/function proxyModelId\(value\)\{return String\(value\|\|""\)\.replace/);
  assert.match(mastra,/JSON\.stringify\(\{model:proxyModelId\(modelId\),messages:/);
  assert.match(mastra,/model:proxyModelId\(modelId\)/);
});
test("Mastra journal serialization tolerates cyclic details and Error objects",()=>{
  assert.match(mastra,/function safeLogValue\(value,key="",seen=new WeakSet\(\),depth=0\)/);
  assert.match(mastra,/seen\.has\(value\)/);
  assert.ok(mastra.includes('return "[Circular]"'));
  assert.match(mastra,/value instanceof Error/);
  assert.match(mastra,/const safe=safeLogValue\(data\)/);
});
test("Mastra API version and package version stay aligned",()=>{
  assert.equal(mastraPkg.version,"0.1.5");
  assert.match(mastra,/APP_VERSION="0.1.5"/);
});


test("browser navigation has adaptive wait budget and stale refs return a fresh snapshot",()=>{
  assert.match(bridge,/const MAX_TOOL_ROUNDS = 60/);
  assert.match(bridge,/waitForBrowserNavigation\(targetId, expectedUrl, previousUrl = null, timeoutMs = 45000\)/);
  assert.match(bridge,/waitForNewBrowserTarget\(expectedUrl, timeoutMs = 45000\)/);
  assert.match(bridge,/async function attachFreshSnapshot\(site,error\)/);
  assert.match(bridge,/refreshedSnapshot:\{/);
  assert.match(bridge,/await attachFreshSnapshot\(site,error\)/);
});
test("media control supports custom player buttons and verifies actual playback",()=>{
  assert.match(bridge,/async function controlBrowserMedia\(site,mode\)/);
  assert.match(bridge,/querySelectorAll\("audio,video"\)/);
  assert.match(bridge,/воспроизвести\|слушать\|запустить/);
  assert.match(bridge,/verified:true,paused:false/);
  assert.match(bridge,/фактическое воспроизведение не подтверждено/);
});
test("Mastra generated images default to Downloads and allow explicit destination",()=>{
  assert.match(mastra,/COSMOS_AGENT_MAX_TOOL_CALLS\)\|\|60/);
  assert.match(mastra,/savePath:z\.string\(\)\.min\(1\)\.max\(1000\)\.optional\(\)/);
  assert.match(mastra,/process\.env\.USERPROFILE\|\|os\.homedir\(\),"Downloads"/);
  assert.match(mastra,/path\.isAbsolute\(savePath\)/);
  assert.match(mastra,/response_format:"b64_json"/);
  assert.doesNotMatch(mastra,/output_format:/);
  assert.match(mastra,/convertImageFormat\(bytes,extension,requestedFormat\)/);
  assert.match(mastra,/await readFile\(filePath\)/);
  assert.match(mastra,/IMAGE_SAVE_VERIFY_FAILED/);
  assert.match(mastra,/format:extension,bytes:bytes\.length/);
});
test("agent budget and web research rules address the observed failures",()=>{
  assert.match(mastra,/MAX_STEPS=Number\(env\.COSMOS_AGENT_MAX_STEPS\)\|\|50/);
  assert.match(mastra,/MAX_CALLS=Number\(env\.COSMOS_AGENT_MAX_TOOL_CALLS\)\|\|60/);
  assert.match(mastra,/первичный источник/);
  assert.match(mastra,/прайс-листы/);
  assert.match(mastra,/HTTP-статус/);
  assert.match(mastra,/refreshedSnapshot/);
  assert.match(mastra,/savePath/);
});

test("VK navigation accepts the official vk.com to vk.ru redirect",()=>{
  assert.match(bridge,/expectedHost === "vk\.com" \|\| expectedHost === "vk\.ru"/);
  assert.match(bridge,/actualHost === "vk\.com" \|\| actualHost === "vk\.ru"/);
});


test("image generation uses only the supported gpt2giga v2 image parameters and converts to the requested format",()=>{
  assert.match(mastra,/fetch\(V2_URL\+"\/images\/generations"/);
  assert.match(mastra,/model:"gpt-image-1",prompt,n:1,response_format:"b64_json"/);
  assert.doesNotMatch(mastra,/output_format:/);
  assert.match(mastra,/async function convertImageFormat\(bytes,sourceExtension,targetFormat\)/);
  assert.match(mastra,/powershell\.exe/);
  assert.match(mastra,/IMAGE_CONVERSION_VERIFY_FAILED/);
  assert.match(mastra,/requestedFormat==="jpg"\?"image\/jpeg":"image\/png"/);
});

test("Bridge and Mastra preserve structured stale-snapshot diagnostics",()=>{
  assert.match(bridge,/details: error\.details \? \{ details: error\.details \} : \{\}/);
  assert.match(mastra,/e\.details=d\.details\|\|null/);
  assert.match(mastra,/details:e\.details\|\|null/);
  assert.match(mastra,/\.\.\.\(e\.details\?\{details:e\.details\}:\{\}\)/);
  assert.match(mastra,/activeTask\.browserEpoch=\(activeTask\.browserEpoch\|\|0\)\+1/);
});

test("browser element click can target visible text inside non-semantic result cards",()=>{
  assert.match(bridge,/const matches=allElements\.filter\(visible\)/);
  assert.match(bridge,/const matches=all\.filter\(visible\)/);
  assert.match(bridge,/item\.text===needle\?100:60/);
});
