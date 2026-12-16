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
  assert.match(bridge,/form\.querySelectorAll\('button,input\[type=button\],input\[type=submit\],\[role=button\]'\)/);
  assert.match(bridge,/throw requireConfirmationError\("Enter заблокирован/);
});
test("browser clicks fail closed except explicit read-only allowlist",()=>{
  assert.match(bridge,/const safeReadOnly=!riskyLabel&&\(safeLabel\|\|navigationLink\|\|el\.getAttribute\("role"\)==="tab"\|\|el\.hasAttribute\("aria-expanded"\)\)/);
  assert.match(bridge,/if\(\(submit\|\|!safeReadOnly\)&&!approved\)/);
  assert.match(bridge,/registerPendingConfirmation\(name, args, error\.message\)/);
});
test("site controls require confirmation unless their label is explicitly read-only",()=>{
  assert.match(bridge,/async function setBrowserControl\(site,field,value,confirmed\)/);
  assert.match(bridge,/if\(!approved&&!\(allowSafeFilter&&el\.tagName==="SELECT"\)\)return \{ok:false,code:"CONFIRMATION_REQUIRED"/);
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
  assert.match(launcher,/health\.mastra\.version -ne '0\.1\.3'/);
  assert.equal(bridgePkg.version,"0.7.13");
  assert.match(bridge,/version: "0\.7\.13"/);
  assert.equal(mastraPkg.version,"0.1.3");
  assert.match(mastra,/APP_VERSION="0\.1\.3"/);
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
  assert.equal(mastraPkg.version,"0.1.3");
  assert.match(mastra,/APP_VERSION="0\.1\.3"/);
});


test("Edge target discovery retries transient CDP fetch failures within a bounded deadline",()=>{
  const start=bridge.indexOf("async function activeSiteTarget(site)");
  const end=bridge.indexOf("\nasync function clickBrowserElement",start);
  const target=bridge.slice(start,end);
  assert.ok(start>=0&&end>start,"activeSiteTarget should be present");
  assert.match(target,/try\s*\{\s*lastTabs=await edgeTargets\(\)/);
  assert.match(target,/const retryable=error instanceof TypeError/);
  assert.match(target,/error\.code==="EDGE_CDP_UNAVAILABLE"/);
  assert.match(target,/EDGE_CDP_DISCOVERY_FAILED/);
  assert.match(target,/error\.retryable=true/);
});

test("image generation records proxy parameter diagnostics without retrying uncertain generation",()=>{
  assert.match(mastra,/expectedProxyVersion:"0\.3\.3a1"/);
  assert.match(mastra,/endpoint=V2_URL\+"\/images\/generations"/);
  assert.match(mastra,/response_format:"b64_json"/);
  assert.match(mastra,/const parameter=upstream\.param\|\|payload\.param\|\|\(unsupportedMatch&&unsupportedMatch\[1\]\)\|\|null/);
  assert.match(mastra,/details:\{httpStatus:response\.status,endpoint,requestModel,expectedProxyVersion:"0\.3\.3a1",requestBodyKeys:\["model","prompt","n","response_format"\],parameter/);
  assert.match(mastra,/Проверь фактическую версию запущенного gpt2giga/);
  assert.doesNotMatch(mastra,/for\s*\(\s*let\s+retry/);
});

test("VK music instructions require exact-track matching and verified player state",()=>{
  assert.match(mastra,/VK MUSIC: Для поиска и запуска конкретной композиции/);
  assert.match(mastra,/сопоставь результат одновременно по названию и исполнителю/i);
  assert.match(mastra,/Не используй общий control_browser_media\(play\)/);
});

test("VK playback controls in Russian are classified as safe media actions",()=>{
  const safeLabelLines=bridge.split("\n").filter(line=>line.includes("const safeLabel="));
  assert.equal(safeLabelLines.length,2,"both ref-click and text-click paths must use the same safe media labels");
  for(const line of safeLabelLines) {
    assert.ok(line.includes("воспроизвести"));
    assert.ok(line.includes("проиграть"));
    assert.ok(line.includes("пауза"));
  }
});
test("image HTTP errors preserve string error messages and extract unsupported parameter names",()=>{
  assert.match(mastra,/typeof payload\.error==="string"\?payload\.error:null/);
  assert.match(mastra,/unsupportedMatch=String\(upstreamMessage\|\|""\)\.match\(\/Unsupported image parameter:\?\\s\*\(\[A-Za-z0-9_\]\+\)\/i\)/);
  assert.match(mastra,/const parameter=upstream\.param\|\|payload\.param\|\|\(unsupportedMatch&&unsupportedMatch\[1\]\)\|\|null/);
  assert.match(mastra,/requestBodyKeys:\["model","prompt","n","response_format"\]/);
  assert.match(mastra,/requestBodyKeys:\["model","prompt","n","response_format"\]/);
  assert.match(mastra,/старый экземпляр прокси/);
});
