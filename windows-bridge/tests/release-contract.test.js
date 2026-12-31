import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge=readFileSync(new URL("../server.js",import.meta.url),"utf8");
const uia=readFileSync(new URL("../browser-uia.ps1",import.meta.url),"utf8");
const vision=readFileSync(new URL("../vision-runtime.js",import.meta.url),"utf8");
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

test("UIA Enter is allowed without confirmation only for a focused search field",()=>{
  const start=uia.indexOf("'press_key' {");
  const end=uia.indexOf("'scroll' {",start);
  assert.ok(start>=0&&end>start,"UIA press_key action must exist");
  const action=uia.slice(start,end);
  assert.match(action,/if\(\$key\.ToUpperInvariant\(\) -eq 'ENTER' -and -not \$p\.confirmed\)/);
  assert.match(action,/\$p\.args\.purpose -ne 'search'/);
  assert.match(action,/\$hint -notmatch '\(\?i\)search\|поиск'/);
  assert.match(action,/code='CONFIRMATION_REQUIRED'/);
  assert.match(action,/SendWait\(\$map\[\$key\.ToUpperInvariant\(\)\]\)/);
});
test("UIA clicks require confirmation for send, publish, delete, payment and other risky labels",()=>{
  const start=uia.indexOf("'click' {");
  const end=uia.indexOf("'type' {",start);
  assert.ok(start>=0&&end>start,"UIA click action must exist");
  const action=uia.slice(start,end);
  assert.match(action,/\$risky='\(отправ\|опубликов/);
  assert.match(action,/\$label -match \$risky -and -not \$p\.confirmed/);
  assert.match(action,/code='CONFIRMATION_REQUIRED'/);
  assert.match(action,/InvokePattern/);
});
test("UIA typing excludes password/read-only fields and verifies physical input by fresh UIA readback",()=>{
  const start=uia.indexOf("'type' {");
  const end=uia.indexOf("'press_key' {",start);
  assert.ok(start>=0&&end>start,"UIA type action must exist");
  const action=uia.slice(start,end);
  assert.match(action,/\$type -eq 'ControlType\.Edit'/);
  assert.match(action,/-not \$_\.Current\.IsPassword/);
  assert.match(action,/\$valuePattern\.Current\.IsReadOnly/);
  assert.match(action,/SendUnicodeText\(\$value\)/);
  assert.match(action,/Current\.HasKeyboardFocus/);
  assert.match(action,/Assert-TargetWindowForeground/);
  assert.match(action,/Find-CurrentElementByRuntimeId/);
  assert.match(action,/INPUT_READBACK_MISMATCH/);
  assert.doesNotMatch(action,/\.SetValue\(/);
});

test("read_browser_page is a UIA-only tool for the active Edge window",()=>{
  assert.match(bridge,/if \(name === "read_browser_page"\) return await browserUia\.run\("read_page", args\)/);
  assert.match(uia,/GetForegroundWindow/);
  assert.match(uia,/addressEditBox/);
  assert.match(uia,/'read_page'\s*\{/);
  assert.match(uia,/TextPattern/);
  assert.match(uia,/mode='uia'/);
  assert.match(uia,/UIA_PAGE_TEXT_UNAVAILABLE/);
});
test("ordinary Edge opening uses the Default profile without CDP setup",()=>{
  const start=bridge.indexOf('if (name === "open_default_browser_url")');
  const end=bridge.indexOf('if (name === "desktop_action")',start);
  assert.ok(start>=0&&end>start,"open_default_browser_url dispatcher must exist");
  const opener=bridge.slice(start,end);
  assert.match(opener,/launchDetached\(executable, \[targetUrl\]\)/);
  assert.match(opener,/profile: "обычный профиль Edge"/);
  assert.match(opener,/accessMode: "no-cdp"/);
  assert.doesNotMatch(opener,/edge:\/\/inspect|remote-debugging-port/i);
});
test("coordinate desktop clicks prefer UI Automation before SendInput",()=>{
  assert.match(uia,/'click_at'\s*\{/);
  assert.match(vision,/browserUia\.run\("click_at"/);
  assert.match(bridge,/action=move[\s\S]*НИКОГДА click/);
  assert.match(mastra,/action="move"[\s\S]*Никогда не подменяй move на click/);
});
test("Bridge package, reported version and launcher version guard agree",()=>{
  assert.equal(bridgePkg.version,"0.7.18");
  assert.match(bridge,/version: "0\.7\.18"/);
  assert.match(launcher,/health\.bridge\.version -notin @\('0\.7\.15','0\.7\.16','0\.7\.17'\)/);
  assert.match(launcher,/ожидалась 0\.7\.17/);
  assert.equal(mastraPkg.version,"0.1.7");
  assert.match(mastra,/APP_VERSION="0\.1\.7"/);
  assert.match(launcher,/health\.mastra\.version -ne '0.1.7'/);
});

test("launcher restarts only authenticated stale Bridge and Mastra versions",()=>{
  assert.match(launcher,/function Stop-TrackedStaleBridge/);
  assert.match(launcher,/\/api\/status/);
  assert.match(launcher,/0\.7\.18/);
  assert.match(launcher,/0\.1\.7/);
  assert.match(launcher,/Stop-TrackedStaleBridge \$token/);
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
  assert.equal(mastraPkg.version,"0.1.7");
  assert.match(mastra,/APP_VERSION="0\.1\.7"/);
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
  const reservation=mastra.indexOf("const task={id:randomUUID(),calls:0,duplicateCalls:0,seen:new Set(),browserEpoch:0,images:[],toolFailures:[],toolFailureCounts:{},failureStreak:null,abortRequested:null,userPrompt:fullPrompt,requiresExecution:requiresToolExecution(fullPrompt)};");
  const activation=mastra.indexOf("activeTask=task;",reservation);
  const history=mastra.indexOf("messages=await readHistory(id);",activation);
  const upload=mastra.indexOf("uploaded.push(await uploadAttachment(item))",history);
  assert.ok(reservation>=0&&activation>reservation&&history>activation&&upload>history,
    "Task lock must be active before any awaited history read or remote file upload");
  assert.match(mastra,/if\(activeTask\)return send\(res,409/);
  assert.match(mastra,/finally\{\s*await Promise\.all\(uploaded\.map/);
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
