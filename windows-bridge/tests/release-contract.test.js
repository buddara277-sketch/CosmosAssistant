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
test("Enter is blocked for submit-capable fields unless explicitly confirmed",()=>{
  assert.match(bridge,/if\(value==="Enter"&&confirmed!==true\)/);
  assert.match(bridge,/const state=await edgeEvaluate\(target,/);
  assert.match(bridge,/if\(intent==="search"&&!state\.search\)throw requireConfirmationError/);
  assert.match(bridge,/if\(intent==="submit"\)throw requireConfirmationError/);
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
  assert.match(launcher,/health\.mastra\.version -ne '0\.1\.5'/);
  assert.equal(bridgePkg.version,"0.7.13");
  assert.match(bridge,/version: "0\.7\.13"/);
  assert.equal(mastraPkg.version,"0.1.5");
  assert.match(mastra,/APP_VERSION="0\.1\.5"/);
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
  assert.match(mastra,/APP_VERSION="0\.1\.5"/);
});


test("Edge navigation uses CDP Page.navigate and recovers replaced targets before timeout",()=>{
  assert.match(bridge,/edgeCommand\(target, \"Page\.navigate\", \{ url: (?:targetUrl|parsed\.href) \}\)/);
  assert.doesNotMatch(bridge,/location\.assign\(/);
  assert.match(bridge,/let selectedId = targetId/);
  assert.match(bridge,/targets\.find\(item => belongsToExpectedSite\(item\.url\)\)/);
  assert.match(bridge,/A final observation closes the race/);
  assert.match(bridge,/const targets = await edgeTargets\(\)/);
  assert.match(bridge,/browserSnapshots\.clear\(\)/);
});
test("Enter search intent is verified against the active DOM field; form submission remains gated",()=>{
  assert.match(bridge,/async function pressBrowserKey\(site,key,confirmed,purpose\)/);
  assert.match(bridge,/el\.matches\('input\[type=search\],\[role=searchbox\]'\)/);
  assert.match(bridge,/if\(intent===\"search\"&&!state\.search\)throw requireConfirmationError/);
  assert.match(bridge,/if\(intent===\"submit\"\)throw requireConfirmationError/);
  assert.match(bridge,/pressBrowserKey\(args\.site,args\.key,context\.confirmed === true,args\.purpose\)/);
  assert.match(bridge,/purpose: \{ type: \"string\", enum: \[\"search\", \"submit\", \"other\"\] \}/);
});
test("browser refs are bound to the exact tab URL and expire after two minutes",()=>{
  assert.match(bridge,/Date\.now\(\)-snapshot\.createdAt>120000/);
  assert.match(bridge,/snap\.targetId!==target\.id\|\|snap\.url!==target\.url/);
  assert.match(bridge,/STALE_REF: сигнатура элемента изменилась/);
  assert.match(bridge,/browserSnapshots\.delete\(snapshotId\)/);
});
test("risky browser clicks remain Bridge-confirmed while public navigation stays guarded",()=>{
  assert.match(bridge,/const riskyLabel=/);
  assert.match(bridge,/const navigationLink=el\.tagName===\"A\"&&!!el\.href/);
  assert.match(bridge,/if\(\(submit\|\|!safeReadOnly\)&&!approved\)/);
  assert.match(bridge,/assertPublicBrowserUrl\(input\)/);
  assert.match(bridge,/registerPendingConfirmation\(name, args, error\.message\)/);
});
