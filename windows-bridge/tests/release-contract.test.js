import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const bridge=readFileSync(new URL("../server.js",import.meta.url),"utf8");
const bridgePkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
const mastra=readFileSync(new URL("../../cosmos-mastra-bridge-integration/scripts/mastra-http.mjs",import.meta.url),"utf8");
const mastraPkg=JSON.parse(readFileSync(new URL("../../cosmos-mastra-bridge-integration/package.json",import.meta.url),"utf8"));
const launcher=readFileSync(new URL("../../scripts/start-cosmos.ps1",import.meta.url),"utf8");
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");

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
  assert.match(bridge,/const safeReadOnly=!riskyLabel&&!riskyHref&&\(safeLabel\|\|navigationLink\|\|el\.getAttribute\("role"\)==="tab"\|\|el\.hasAttribute\("aria-expanded"\)\)/);
  assert.match(bridge,/const safeReadOnly=safeAnchor&&!riskyLabel&&!riskyHref&&\(safeLabel\|\|navigationLink\|\|el\.getAttribute\("role"\)==="tab"\|\|el\.hasAttribute\("aria-expanded"\)\)/);
  assert.match(bridge,/if\(\(submit\|\|!safeReadOnly\)&&!approved\)/);
  assert.match(bridge,/registerPendingConfirmation\(name, args, error\.message\)/);
});
test("ref clicks validate anchor URLs before treating navigation as read-only",()=>{
  assert.match(bridge,/const inspectLink=function\(selector,signature\)/);
  assert.match(bridge,/const safeHref=inspected\.href\?await assertPublicBrowserUrl\(inspected\.href\):null/);
  assert.match(bridge,/if\(el\.tagName==="A"&&\(!expectedHref\|\|el\.href!==expectedHref\)\)/);
  assert.match(bridge,/const safeAnchor=el\.tagName!=="A"\|\|\(!el\.closest\("form"\)&&!!expectedHref\)/);
});
test("browser typing excludes password and non-text input controls",()=>{
  assert.match(bridge,/const allowedInputTypes=\["text","search","email","url","tel","number","date","time","month","week"\]/);
  assert.match(bridge,/if\(!editable\)return \{ok:false,error:"Этот тип элемента не разрешён для ввода текста\."/);
  assert.match(bridge,/not\(\[type='password'\]\).*not\(\[type='submit'\]\).*not\(\[type='button'\]\)/);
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


test("Interactive Edge helpers retain CDP target recovery",()=>{
  assert.match(bridge,/async function edgeCommand\(target,method,params=\{\}\)/);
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
  assert.match(bridge,/const navigationLink=el\.tagName===\"A\"&&!!expectedHref/);
  assert.match(bridge,/if\(\(submit\|\|!safeReadOnly\)&&!approved\)/);
  assert.match(bridge,/assertPublicBrowserUrl\(input\)/);
  assert.match(bridge,/registerPendingConfirmation\(name, args, error\.message\)/);
});


test("Edge Default URL opening does not require CDP; interactive DOM access stays separate",()=>{
  const start=bridge.indexOf("async function openBrowserSite(input) {");
  const end=bridge.indexOf("\n\nasync function readEdgeDevToolsPort()",start);
  assert.ok(start>=0&&end>start,"ordinary Edge URL opener must be present");
  const opener=bridge.slice(start,end);
  assert.match(opener,/launchDetached\(edge, \[targetUrl\]\)/);
  assert.match(opener,/usesRemoteDebugging: false/);
  assert.doesNotMatch(opener,/edgeTargets\(|DevToolsActivePort|launchDetached\(edge, \["edge:\/\/inspect"\]\)/);
  assert.match(bridge,/async function openBrowserUrl\(input\) \{ return await openBrowserSite\(input\); \}/);
  assert.match(bridge,/async function readEdgeDevToolsPort\(\)/);
  assert.doesNotMatch(bridge,/debuggingSetupUrl:\s*"edge:\/\/inspect"/);
});
test("chat UI restores file and photo attachments with bounded size and retry-safe state",()=>{
  assert.match(html,/id="fileInput" type="file" multiple/);
  assert.match(html,/id="attach" class="attach-btn"/);
  assert.match(html,/ATTACHMENT_MAX_COUNT=10/);
  assert.match(html,/ATTACHMENT_MAX_FILE=10\*1024\*1024/);
  assert.match(html,/ATTACHMENT_MAX_TOTAL=20\*1024\*1024/);
  assert.match(html,/async function addSelectedFiles\(files\)/);
  assert.match(html,/reader\.readAsDataURL\(file\)/);
  assert.match(html,/kind:"document",dataUrl:await readAsDataUrl\(file\)/);
  assert.match(html,/kind:"text",text:await file\.text\(\)/);
  assert.match(html,/remove\.onclick=\(\)=>\{pendingAttachments=pendingAttachments\.filter/);
  assert.match(html,/JSON\.stringify\(\{conversationId,message,attachments\}\)/);
  assert.match(html,/pendingAttachments=\[\];renderAttachmentPreview\(\)/);
  assert.match(html,/finally\{if\(!awaitingApproval\)\{busy=false;\$\("send"\)\.disabled=false;\$\("attach"\)\.disabled=false/);
});
test("Mastra attachment backend accepts bounded JSON payloads and uploads binary files to GigaChat",()=>{
  assert.match(mastra,/MAX_BODY=32\*1024\*1024/);
  assert.match(mastra,/if\(attachments\.length>10\)/);
  assert.match(mastra,/size>10\*1024\*1024/);
  assert.match(mastra,/totalBytes>20\*1024\*1024/);
  assert.match(mastra,/async function uploadAttachment\(item\)/);
  assert.match(mastra,/form\.append\("purpose","general"\)/);
  assert.match(mastra,/MODEL_URL\+"\/files"/);
  assert.match(mastra,/async function requestGigaChatAttachments/);
});

test("Mastra reserves the active task before reading history or uploading attachments",()=>{
  const reservation=mastra.indexOf("const task={id:randomUUID(),calls:0,duplicateCalls:0,seen:new Set(),browserEpoch:0,images:[]};");
  const activation=mastra.indexOf("activeTask=task;",reservation);
  const history=mastra.indexOf("messages=await readHistory(id);",activation);
  const upload=mastra.indexOf("uploaded.push(await uploadAttachment(item))",history);
  assert.ok(reservation>=0&&activation>reservation&&history>activation&&upload>history,
    "Task lock must be active before any awaited history read or remote file upload");
  assert.match(mastra,/if\(activeTask\)return send\(res,409/);
  assert.match(mastra,/finally\{\s*await Promise\.all\(uploaded\.map/);
});

test("browser ref safe-label allowlist permits navigation and read-only actions only",()=>{
  assert.match(bridge,/const safeLabel=\/\^\(назад\|далее\|впер\[её\]д[\s\S]{0,600}открыть\|перейти\|просмотреть\|читать\|open\|go\|view/);
  assert.match(bridge,/const safeReadOnly=!riskyLabel&&!riskyHref&&\(safeLabel\|\|navigationLink/);
  assert.match(bridge,/if\(\(submit\|\|!safeReadOnly\)&&!approved\)/);
});

test("Bridge connection status is isolated from Mastra and optional panel failures",()=>{
  const connect=html.slice(html.indexOf("async function connectBridge()"),html.indexOf('$("connect").onclick=connectBridge'));
  assert.match(connect,/Bridge недоступен:/);
  assert.match(connect,/Bridge online · Mastra: ошибка подключения/);
  assert.match(connect,/await refreshJournal\(\)/);
  assert.doesNotMatch(connect,/Ошибка DOM \/ Bridge/);
  assert.match(connect,/try\{await loadRoots\(\)\}catch/);
  assert.match(connect,/try\{await refreshGitHubMonitor\(\)\}catch/);
});

test("browser snapshot falls back to read-only UIA page text when CDP is unavailable",()=>{
  const start=bridge.indexOf("async function getBrowserSnapshot(site)");
  const end=bridge.indexOf("function getSnapshotEntry",start);
  assert.ok(start>=0&&end>start,"browser snapshot implementation must exist");
  const snapshot=bridge.slice(start,end);
  assert.match(snapshot,/EDGE_CDP_UNAVAILABLE/);
  assert.ok(snapshot.includes("readActiveBrowserPage(site||fallbackUrl)"));
  assert.ok(snapshot.includes("pageText:String(page.text)"));
  assert.ok(snapshot.includes("interactive:false"));
  assert.ok(snapshot.includes("mode:page.mode"));
  assert.match(bridge,/BROWSER_SNAPSHOT_READ_ONLY/);
  assert.match(bridge,/readOnly:true/);
  assert.ok(bridge.includes("Не сообщай, что чтение невозможно только из-за EDGE_CDP_UNAVAILABLE"));
  assert.ok(bridge.includes("никогда не проси включать Remote debugging или edge://inspect"));
});
