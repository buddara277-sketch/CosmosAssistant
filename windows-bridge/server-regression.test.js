"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"server.js"),"utf8");
const html=fs.readFileSync(path.join(__dirname,"index.html"),"utf8");
function extractFunction(name,isAsync=false){
  const signature=(isAsync?"async ":"")+"function "+name+"(";
  const start=source.indexOf(signature);
  assert.notEqual(start,-1,"Missing "+name);
  const open=source.indexOf("{",start);
  let depth=0,quote=null,escaped=false;
  for(let i=open;i<source.length;i++){
    const ch=source[i];
    if(quote){
      if(escaped){escaped=false;continue;}
      if(ch==="\\"){escaped=true;continue;}
      if(ch===quote)quote=null;
      continue;
    }
    if(ch==="\""||ch==="'"||ch.charCodeAt(0)===96){quote=ch;continue;}
    if(ch==="{")depth++;
    else if(ch==="}"&&--depth===0)return source.slice(start,i+1);
  }
  throw new Error("Unclosed function "+name);
}
test("DNS resolver caches positive answers for 90 seconds",async()=>{
  const code=extractFunction("resolvePublicAddresses",true);
  let calls=0,clock=1000;
  const cache=new Map();
  const fn=vm.runInNewContext("("+code+")",{dns:{lookup:async(host,options)=>{calls++;assert.equal(host,"example.com");assert.equal(options.all,true);return [{address:"93.184.216.34",family:4}]}},dnsResolutionCache:cache,Promise,setTimeout,clearTimeout,Date});
  const first=await fn("EXAMPLE.COM",{now:()=>clock,cache});
  const second=await fn("example.com",{now:()=>clock+89999,cache});
  assert.equal(calls,1);
  assert.deepEqual(JSON.parse(JSON.stringify(first)),[{address:"93.184.216.34",family:4}]);
  assert.deepEqual(JSON.parse(JSON.stringify(second)),[{address:"93.184.216.34",family:4}]);
  clock+=90001;
  await fn("example.com",{now:()=>clock,cache});
  assert.equal(calls,2);
});
test("terminal DNS failures fail fast without A/AAAA fallback and are briefly cached",async()=>{
  const code=extractFunction("resolvePublicAddresses",true);
  let lookupCalls=0,clock=1000;
  const cache=new Map();
  const fn=vm.runInNewContext("("+code+")",{dns:{lookup:async()=>{lookupCalls++;throw Object.assign(new Error("not found"),{code:"ENOTFOUND"})}},dnsResolutionCache:cache,Promise,setTimeout,clearTimeout,Date});
  await assert.rejects(fn("missing.example",{now:()=>clock,cache}),error=>error.code==="DNS_RESOLUTION_FAILED"&&error.details.nativeCode==="ENOTFOUND"&&error.details.attempts===1);
  await assert.rejects(fn("missing.example",{now:()=>clock+1000,cache}),error=>error.details.cached===true);
  assert.equal(lookupCalls,1);
});
test("only EAI_AGAIN receives one bounded retry",async()=>{
  const code=extractFunction("resolvePublicAddresses",true);
  let calls=0,sleeps=0;
  const cache=new Map();
  const fn=vm.runInNewContext("("+code+")",{dns:{lookup:async()=>{calls++;if(calls===1)throw Object.assign(new Error("temporary"),{code:"EAI_AGAIN"});return [{address:"93.184.216.34",family:4}]}},dnsResolutionCache:cache,Promise,setTimeout,clearTimeout,Date});
  const result=await fn("retry.example",{cache,now:()=>1000,sleep:async ms=>{sleeps+=ms}});
  assert.equal(calls,2);
  assert.equal(sleeps,250);
  assert.equal(result[0].address,"93.184.216.34");
});
test("DNS lookup has a five-second upper bound",async()=>{
  const code=extractFunction("resolvePublicAddresses",true);
  const cache=new Map();
  const fn=vm.runInNewContext("("+code+")",{dns:{lookup:()=>new Promise(()=>{})},dnsResolutionCache:cache,Promise,setTimeout,clearTimeout,Date});
  await assert.rejects(fn("slow.example",{cache,now:()=>1000}),error=>error.code==="DNS_RESOLUTION_FAILED"&&error.details.nativeCode==="DNS_LOOKUP_TIMEOUT");
});
test("Edge target enumeration adopts the initial about:blank page as active",()=>{
  assert.match(source,/else if \(!activeBrowserTargetId && targets\.length\) \{\s*\/\/ Register the initial about:blank page as the active Cosmos tab\./);
});
test("openBrowserUrl reuses an about:blank Cosmos page and no longer requires a manual Edge launch",()=>{
  const fn=extractFunction("openBrowserUrl",true);
  assert.match(fn,/targets\.find\(t=>t\.url==="about:blank"\)\|\|targets\[0\]/);
  assert.match(fn,/Bridge должен сначала подключиться или запустить профиль Cosmos/);
  assert.doesNotMatch(fn,/Сначала открой Edge кнопкой Cosmos Assistant/);
});
test("current Edge site selection accepts the initial about:blank page",()=>{
  const fn=extractFunction("activeSiteTarget",true);
  assert.match(fn,/tabs\.find\(x=>x\.url==="about:blank"\)\|\|tabs\[0\]/);
  assert.match(fn,/if\(t\.url!=="about:blank"\)validatePublicUrl/);
});
test("public page fetch uses the retrying DNS resolver",()=>{
  const i=source.indexOf("async function requestPublicPage");
  const block=source.slice(i,source.indexOf("async function fetchWebPage",i));
  assert.match(block,/await resolvePublicAddresses\(host\)/);
  assert.doesNotMatch(block,/await dns\.lookup\(host/);
});
test("token usage supports OpenAI and alternate provider field names",()=>{
  const fn=vm.runInNewContext("("+extractFunction("normalizeTokenUsage")+")");
  assert.deepEqual(JSON.parse(JSON.stringify(fn({prompt_tokens:120,completion_tokens:30}))),{prompt_tokens:120,completion_tokens:30,total_tokens:150});
  assert.deepEqual(JSON.parse(JSON.stringify(fn({input_tokens:40,output_tokens:10,total_tokens:50}))),{prompt_tokens:40,completion_tokens:10,total_tokens:50});
  assert.deepEqual(JSON.parse(JSON.stringify(fn({promptTokens:7,completionTokens:3}))),{prompt_tokens:7,completion_tokens:3,total_tokens:10});
});
test("DOCX creation requires explicit format and cannot silently fall back to TXT",()=>{
  assert.match(source,/Обязательно укажи формат документа: docx, txt или md/);
  assert.match(source,/required: \["path", "content", "format"\]/);
});
test("Edge timeouts carry structured diagnostics and warn against blind retries",()=>{
  assert.match(source,/EDGE_EVALUATE_TIMEOUT/);
  assert.match(source,/EDGE_COMMAND_TIMEOUT/);
  assert.match(source,/EDGE_DEVTOOLS_ERROR/);
  assert.match(source,/EDGE_WEBSOCKET_ERROR/);
  assert.match(source,/mayHaveCompleted:true/);
});
test("CLICK_BLOCKED includes the element that intercepted the click",()=>{
  assert.match(source,/CLICK_BLOCKED: точка клика перекрыта другим элементом\.",blocker/);
  assert.match(source,/result&&result.blocker/);
});
test("Office PowerShell scripts are written with a UTF-8 BOM",()=>{
  assert.match(source,/writeFile\(sp,"\\uFEFF"\+script/);
});

test("tool-only oversized transcript tail preserves the latest user request and removes orphan tool pairs",()=>{
  const compact=vm.runInNewContext("("+extractFunction("compactTranscript")+")",{
    normalizeTranscript:items=>items,MAX_TRANSCRIPT_CHARS:1000,MAX_TRANSCRIPT_MESSAGES:80,JSON,Set
  });
  const messages=[{role:"system",content:"system instructions"},{role:"user",content:"latest VK task"}];
  for(let i=0;i<8;i++){
    const id="call-"+i;
    messages.push({role:"assistant",content:null,tool_calls:[{id,function:{name:"get_browser_snapshot",arguments:"{}"}}]});
    messages.push({role:"tool",tool_call_id:id,content:"snapshot "+i+" "+ "x".repeat(2400)});
  }
  const result=compact(messages);
  assert.deepEqual(result.map(message=>message.role),["system","user"]);
  assert.equal(result[1].content,"latest VK task");
  assert.equal(result.some(message=>message.role==="tool"||message.role==="function"),false);
  assert.equal(result.some(message=>message.role==="assistant"&&message.tool_calls),false);
});
test("transcript compaction keeps complete assistant tool-call and result pairs when they fit",()=>{
  const compact=vm.runInNewContext("("+extractFunction("compactTranscript")+")",{
    normalizeTranscript:items=>items,MAX_TRANSCRIPT_CHARS:20000,MAX_TRANSCRIPT_MESSAGES:80,JSON,Set
  });
  const messages=[
    {role:"system",content:"system"},
    {role:"user",content:"latest request"},
    {role:"assistant",content:null,tool_calls:[{id:"c1",function:{name:"get_browser_snapshot",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"c1",content:"snapshot result"}
  ];
  const result=compact(messages);
  assert.deepEqual(result.map(message=>message.role),["system","user","assistant","tool"]);
  assert.equal(result[2].tool_calls[0].id,result[3].tool_call_id);
});
test("tool-only oversized transcript tail preserves the latest user request and removes orphan tool pairs",()=>{
  const compact=vm.runInNewContext("("+extractFunction("compactTranscript")+")",{
    normalizeTranscript:items=>items,MAX_TRANSCRIPT_CHARS:1000,MAX_TRANSCRIPT_MESSAGES:80,JSON,Set
  });
  const messages=[{role:"system",content:"system instructions"},{role:"user",content:"latest VK task"}];
  for(let i=0;i<8;i++){
    const id="call-"+i;
    messages.push({role:"assistant",content:null,tool_calls:[{id,function:{name:"get_browser_snapshot",arguments:"{}"}}]});
    messages.push({role:"tool",tool_call_id:id,content:"snapshot "+i+" "+ "x".repeat(2400)});
  }
  const result=compact(messages);
  assert.deepEqual(result.map(message=>message.role),["system","user"]);
  assert.equal(result[1].content,"latest VK task");
  assert.equal(result.some(message=>message.role==="tool"||message.role==="function"),false);
  assert.equal(result.some(message=>message.role==="assistant"&&message.tool_calls),false);
});
test("transcript compaction keeps complete assistant tool-call and result pairs when they fit",()=>{
  const compact=vm.runInNewContext("("+extractFunction("compactTranscript")+")",{
    normalizeTranscript:items=>items,MAX_TRANSCRIPT_CHARS:20000,MAX_TRANSCRIPT_MESSAGES:80,JSON,Set
  });
  const messages=[
    {role:"system",content:"system"},
    {role:"user",content:"latest request"},
    {role:"assistant",content:null,tool_calls:[{id:"c1",function:{name:"get_browser_snapshot",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"c1",content:"snapshot result"}
  ];
  const result=compact(messages);
  assert.deepEqual(result.map(message=>message.role),["system","user","assistant","tool"]);
  assert.equal(result[2].tool_calls[0].id,result[3].tool_call_id);
});
test("research transcript compaction never starts with orphan tool results",()=>{
  const compact=vm.runInNewContext("("+extractFunction("compactTranscript")+")",{
    normalizeTranscript:items=>items,
    MAX_TRANSCRIPT_CHARS:10000,
    MAX_TRANSCRIPT_MESSAGES:3
  });
  const result=compact([
    {role:"system",content:"system"},
    {role:"user",content:"old request"},
    {role:"assistant",tool_calls:[{id:"c1"}],content:null},
    {role:"tool",tool_call_id:"c1",content:"old result"},
    {role:"user",content:"latest request"},
    {role:"assistant",content:"latest answer"}
  ]);
  assert.equal(result[0].role,"system");
  assert.notEqual(result[1]?.role,"tool");
  assert.ok(result.length<=4);
});
test("Cosmos attach auto-launches a fresh isolated profile only when no process owns it",async()=>{
 const fn=vm.runInNewContext("("+extractFunction("launchCosmosEdgeForAttach",true)+")",{
  process:{platform:"win32"},path,
  addDiagnosticLog:()=>{},activeEdgeUserDataDir:null,BROWSER_PROFILE_DIR:"C:\\Cosmos\\EdgeProfile"
 });
 const browser={id:"browser"};
 let launchArgs=null,connectedEndpoint=null;
 const result=await fn({connect:async()=>browser},{
  profileMode:"cosmos",platform:"win32",userDataDir:"C:\\Cosmos\\EdgeProfile",
  getRunningEdgeProcesses:()=>[],
  findEdgeProcessesUsingProfile:()=>[],
  edgeExecutable:"msedge.exe",
  launchDetached:async(_exe,args)=>{launchArgs=args;return {pid:4321};},
  readEdgeDevToolsEndpoint:async()=>({port:9333,wsEndpoint:"ws://127.0.0.1:9333/devtools/browser/test"}),
  isLocalTcpPortListening:async port=>port===9333,
  connect:async endpoint=>{connectedEndpoint=endpoint;return browser;},
  timeoutMs:100,now:()=>0,sleep:async()=>{}
 });
 assert.equal(result.browser,browser);
 assert.equal(result.endpoint.port,9333);
 assert.equal(result.endpointSource,"cosmos-auto-attach");
 assert.ok(launchArgs.includes("--remote-debugging-port=0"));
 assert.ok(launchArgs.includes("--user-data-dir=C:\\Cosmos\\EdgeProfile"));
 assert.equal(connectedEndpoint.port,9333);
});

test("Cosmos attach never launches a duplicate when the isolated profile has a live owner",async()=>{
 const fn=vm.runInNewContext("("+extractFunction("launchCosmosEdgeForAttach",true)+")",{
  process:{platform:"win32"},path,addDiagnosticLog:()=>{},activeEdgeUserDataDir:null,
  BROWSER_PROFILE_DIR:"C:\\Cosmos\\EdgeProfile"
 });
 let launched=false;
 await assert.rejects(fn({},{
  profileMode:"cosmos",platform:"win32",userDataDir:"C:\\Cosmos\\EdgeProfile",
  getRunningEdgeProcesses:()=>[{ProcessId:77}],
  findEdgeProcessesUsingProfile:processes=>processes,
  edgeExecutable:"msedge.exe",launchDetached:async()=>{launched=true;return {pid:1};},
  timeoutMs:100
 }),error=>error.code==="EDGE_COSMOS_PROFILE_IN_USE");
 assert.equal(launched,false);
});

test("Cosmos attach reports an owned launch PID when DevToolsActivePort never appears",async()=>{
 const sandbox={
  process:{platform:"win32"},path,addDiagnosticLog:(event,data)=>logs.push({event,data}),
  activeEdgeUserDataDir:"C:\\Cosmos\\EdgeProfile",BROWSER_PROFILE_DIR:"C:\\Cosmos\\EdgeProfile"
 };
 const fn=vm.runInNewContext("("+extractFunction("launchCosmosEdgeForAttach",true)+")",sandbox);
 const logs=[];
 let clock=0,launchCount=0,processChecks=0;
 await assert.rejects(fn({},{
  profileMode:"cosmos",platform:"win32",userDataDir:"C:\\Cosmos\\EdgeProfile",
  getRunningEdgeProcesses:()=>++processChecks===1?[]:[{ProcessId:9876,CommandLine:'msedge.exe --user-data-dir="C:\\Cosmos\\EdgeProfile"'}],
  findEdgeProcessesUsingProfile:processes=>processes,
  edgeExecutable:"msedge.exe",launchDetached:async()=>{launchCount++;return {pid:9876};},
  killProcessTree:async pid=>{assert.equal(pid,9876);return true;},
  readEdgeDevToolsEndpoint:async()=>{const e=new Error("ENOENT");e.code="ENOENT";throw e;},
  isLocalTcpPortListening:async()=>false,
  timeoutMs:500,now:()=>clock,sleep:async ms=>{clock+=ms;},
  dispatcherFactory:()=>({})
 }),error=>{
  assert.equal(error.code,"EDGE_LAUNCH_ENDPOINT_TIMEOUT");
  assert.equal(error.details.launchPid,9876);
  assert.equal(error.details.processTerminated,true);
  assert.equal(sandbox.activeEdgeUserDataDir,null);
  assert.match(error.message,/PID 9876/);
  assert.match(error.message,/состояние профиля очищено/);
  return true;
 });
 assert.equal(launchCount,1);
 const failure=logs.find(item=>item.event==="edge_launch_cdp_failed");
 assert.equal(failure.data.launchPid,9876);
 assert.equal(failure.data.code,"EDGE_LAUNCH_ENDPOINT_TIMEOUT");
});

test("a restarted Bridge reattaches to the persisted Cosmos Edge endpoint instead of launching another browser",async()=>{
 const helper=extractFunction("connectToExistingEdgeProfile",true);
 const getContext=extractFunction("getPuppeteerContext",true);
 const calls={read:[],connect:[],launch:0,logs:[]};
 const browser={browserContexts:()=>[{}],on:()=>{}};
 const puppeteer={connect:async options=>{calls.connect.push(options);return browser;}};
 const context={
  path,Set,Map,WeakMap,Promise,Error,String,Number,Date,
  puppeteerBrowser:null,puppeteerContext:null,puppeteerConnectPromise:null,
  activeEdgeUserDataDir:null,activeBrowserTargetId:null,
  puppeteerPageById:new Map(),puppeteerSessions:new WeakMap(),
  browserProfileSelection:{mode:"cosmos"},EDGE_USER_DATA_DIR:"C:\\Edge\\Default",
  loadPuppeteerCore:async()=>puppeteer,
  currentEdgeLaunchConfig:()=>({userDataDir:"C:\\Cosmos\\EdgeProfile"}),
  readEdgeDevToolsEndpoint:async dir=>{calls.read.push(dir);return {port:9444,wsEndpoint:"ws://127.0.0.1:9444/devtools/browser/persisted",filePath:dir+"\\DevToolsActivePort"};},
  isLocalTcpPortListening:async port=>port===9444,
  addDiagnosticLog:(event,data)=>calls.logs.push({event,data}),
  launchCosmosEdgeForAttach:async()=>{calls.launch++;throw new Error("must not launch");}
 };
 const fn=vm.runInNewContext("(async()=>{const connectToExistingEdgeProfile=("+helper+");const getPuppeteerContext=("+getContext+");return await getPuppeteerContext();})()",context);
 const result=await fn;
 assert.ok(result);
 assert.deepEqual(calls.read,["C:\\Cosmos\\EdgeProfile"]);
 assert.equal(calls.connect.length,1);
 assert.equal(calls.connect[0].browserWSEndpoint,"ws://127.0.0.1:9444/devtools/browser/persisted");
 assert.equal(calls.launch,0);
 assert.ok(calls.logs.some(item=>item.event==="edge_puppeteer_connected"&&item.data.endpointSource==="selected-profile"));
});

test("Cosmos auto-attach is disabled for a selected personal Edge profile",async()=>{
 const fn=vm.runInNewContext("("+extractFunction("launchCosmosEdgeForAttach",true)+")",{
  process:{platform:"win32"},path,addDiagnosticLog:()=>{},activeEdgeUserDataDir:null,
  BROWSER_PROFILE_DIR:"C:\\Cosmos\\EdgeProfile"
 });
 const result=await fn({}, {profileMode:"user"});
 assert.equal(result,null);
});

test("getPuppeteerContext invokes the isolated auto-launch fallback only in Cosmos mode",()=>{
 const block=extractFunction("getPuppeteerContext",true);
 assert.match(block,/if \(!browser && browserProfileSelection\.mode === "cosmos"\)/);
 assert.match(block,/launchCosmosEdgeForAttach\(puppeteer\)/);
 assert.match(source,/--remote-debugging-port=0/);
});

test("Edge profile messaging distinguishes isolated Cosmos mode from personal tabs",()=>{
 assert.match(source,/Переключение на Cosmos не даёт доступа к личным вкладкам/);
 assert.doesNotMatch(source,/обычные окна Edge должны быть закрыты/i);
 assert.doesNotMatch(source,/Порт 9222 не слушается/);
 assert.match(source,/edge:\/\/inspect/);
});

test("Edge profile detection finds an already-running default profile and ignores child processes",()=>{
 const normalize=vm.runInNewContext("("+extractFunction("normalizeEdgeProfilePath")+")",{path});
 const find=vm.runInNewContext("("+extractFunction("findEdgeProcessesUsingProfile")+")",{
  normalizeEdgeProfilePath:normalize,
  EDGE_USER_DATA_DIR:"C:\\Users\\User1\\AppData\\Local\\Microsoft\\Edge\\User Data",
  path
 });
 const processes=[
  {ProcessId:10260,CommandLine:'"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" --profile-directory=Default'},
  {ProcessId:12828,CommandLine:'msedge.exe --type=renderer'},
  {ProcessId:20000,CommandLine:'msedge.exe --user-data-dir="D:\\Cosmos\\EdgeProfile" --remote-debugging-port=9222'}
 ];
 assert.deepEqual(JSON.parse(JSON.stringify(find(processes,"C:\\Users\\User1\\AppData\\Local\\Microsoft\\Edge\\User Data"))),[processes[0]]);
 assert.deepEqual(JSON.parse(JSON.stringify(find(processes,"D:\\Cosmos\\EdgeProfile"))),[processes[2]]);
 assert.deepEqual(JSON.parse(JSON.stringify(find(processes,"D:\\OtherProfile"))),[]);
});

test("Edge launch refuses to create a recovery window when the selected profile is already running without CDP",()=>{
 const start=source.indexOf("async function openBrowserSite");
 const block=source.slice(start,source.indexOf("async function getEdgeRecoveryContext",start));
 assert.match(block,/getRunningEdgeProcesses\(\)/);
 assert.match(block,/findEdgeProcessesUsingProfile\(runningEdgeProcesses, primaryConfig\.userDataDir\)/);
 assert.match(block,/EDGE_PROFILE_IN_USE_WITHOUT_CDP/);
 assert.match(block,/duplicateLaunchPrevented:\s*true/);
 assert.ok(block.indexOf("EDGE_PROFILE_IN_USE_WITHOUT_CDP")<block.indexOf("const edge = findEdgeExecutable()"));
 assert.doesNotMatch(block,/Закрой все окна Edge обычным способом/);
 assert.match(block,/Bridge не будет закрывать обычные окна Edge/);
});

test("browser navigation delegates DOM readiness to Puppeteer",()=>{
  assert.match(source,/async function waitForBrowserNavigation/);
  assert.match(source,/page\.waitForFunction\(\(\) => document\.readyState/);
  assert.match(source,/EDGE_NAVIGATION_TIMEOUT/);
  assert.doesNotMatch(source,/page\.waitForLoadState/);
  assert.doesNotMatch(source,/document\.addEventListener\('DOMContentLoaded'/);
});

test("Puppeteer navigation waits for DOM readiness even when reloading the same URL",async()=>{
 const code=extractFunction("waitForBrowserNavigation",true);
 const target={id:"tab-1",url:"https://vk.ru/feed",title:"Лента новостей"};
 const calls=[];
 const page={
  waitForFunction:async(fn,options)=>{calls.push({ready:fn.toString(),timeout:options.timeout});},
  url:()=> "https://vk.ru/feed",
  evaluate:async()=> "complete",
  title:async()=> "Лента новостей"
 };
 const context={
  Date,Number,Promise,setTimeout,
  edgeTargets:async()=>[target],
  getPuppeteerPage:()=>page,
  assertPublicBrowserUrl:async()=>true,
  waitForPageNetworkQuiet:async()=>({quiet:true,waitedMs:1}),
  addDiagnosticLog:()=>{},
  activeBrowserTargetId:null
 };
 const fn=vm.runInNewContext("("+code+")",context);
 const result=await fn("tab-1","https://vk.ru/feed","https://vk.ru/feed",100);
 assert.equal(result.url,"https://vk.ru/feed");
 assert.equal(result.readyState,"complete");
 assert.equal(context.activeBrowserTargetId,"tab-1");
 assert.equal(calls.length,1);
 assert.equal(calls[0].timeout,100);
 assert.match(calls[0].ready,/interactive/);
});
test("DevToolsActivePort accepts Edge's actual local port and validates the WebSocket path",async()=>{
 const code=extractFunction("readEdgeDevToolsEndpoint",true);
 const fn=vm.runInNewContext("("+code+")",{path,Error,String,Number,RegExp});
 const fsOk={promises:{readFile:async()=> "9333\r\n/devtools/browser/5d66b17f-14d0-46f0-bb0d-566f759eeb3f\r\n"}};
 const result=await fn("C:/Users/User1/AppData/Local/Microsoft/Edge/User Data",fsOk);
 assert.equal(result.port,9333);
 assert.equal(result.wsEndpoint,"ws://127.0.0.1:9333/devtools/browser/5d66b17f-14d0-46f0-bb0d-566f759eeb3f");
 const invalid={promises:{readFile:async()=> "70000\n/devtools/browser/abc"}};
 await assert.rejects(()=>fn("C:/Edge",invalid),error=>error.code==="EDGE_DEVTOOLS_ENDPOINT_INVALID");
});
test("Puppeteer attaches through the DevToolsActivePort WebSocket and never closes the user browser",()=>{
 assert.match(source,/async function connectToExistingEdgeProfile/);
 assert.match(source,/browserWSEndpoint: endpoint\.wsEndpoint/);
 assert.match(source,/browser\.browserContexts\(\)/);
 assert.match(source,/browser\.disconnect\(\)/);
 assert.doesNotMatch(source,/browser\.close\(/);
 assert.match(source,/page\.createCDPSession\(\)/);
 assert.doesNotMatch(source,/page\.context\(\)\.newCDPSession/);
});

test("opening a new browser tab returns the generated tab id",()=>{
 const block=source.slice(source.indexOf("async function openBrowserTab"),source.indexOf("async function switchBrowserTab"));
 assert.match(block,/return \{ success: true, id, title:/);
 assert.doesNotMatch(block,/id:\s*target\.id/);
});

test("both browser click paths report click blockers instead of clicking through overlays",()=>{
  const refClick=source.slice(source.indexOf("async function clickBrowserRef"),source.indexOf("async function dismissBrowserOverlay"));
  const textClick=source.slice(source.indexOf("async function clickBrowserElement"),source.indexOf("async function typeBrowserText"));
  assert.ok(refClick.includes("browserOverlaySelectorInPage.toString()"));
  assert.ok(textClick.includes("browserOverlaySelectorInPage.toString()"));
  assert.ok((source.match(/CLICK_BLOCKED: точка клика перекрыта другим элементом/g)||[]).length>=2);
});
test("confirmation resolution resumes the saved assistant turn",()=>{
  assert.ok(source.includes("pendingCalls: pending.remainingCalls || []"));
  assert.ok(source.includes("completedCall: { item: pending.item, result: toolResult }"));
  assert.ok(source.includes("recordConfirmedAction(pending.resumeState,pending.name,toolResult)"));
});
test("media playback is reported only after verified active state",()=>{
  assert.match(source,/verified:true,paused:false/);
  assert.match(source,/verified:true,paused:true/);
});

test("tool budget is bounded and counts actual tool invocations",()=>{
  const normalize=vm.runInNewContext("("+extractFunction("normalizeToolBudget")+")",{MAX_TOOL_BUDGET:100,DEFAULT_TOOL_BUDGET:75});
  assert.equal(normalize(25),50);
  assert.equal(normalize(75),75);
  assert.equal(normalize(1000),100);
  assert.ok(source.includes("state.toolCallsUsed++"));
  assert.ok(source.includes("registerToolFailure(state,callName,errorCode)"));
  assert.match(source,/function registerToolFailure/);
});
test("working folders include Desktop Ai and validate saved output",()=>{
  assert.ok(source.includes("    desktop,"));
  assert.ok(source.includes("fs.promises.realpath(parent)"));
  assert.ok(source.includes("verification?.verified!==true"));
  assert.ok(source.includes("Number(result.sheets)!==normalized.length"));
});
test("browser snapshot exposes accessible names but never returns text-entry values",async()=>{
  const code=extractFunction("getBrowserSnapshot",true);
  const root={nodeType:1,tagName:"HTML",id:"",children:[],parentElement:null};
  const makeElement=(tag,attrs,props)=>{
    const element={nodeType:1,tagName:tag.toUpperCase(),id:attrs.id||"",children:[],parentElement:root,labels:[],disabled:false,readOnly:false,isContentEditable:false,...props};
    element.getAttribute=name=>Object.prototype.hasOwnProperty.call(attrs,name)?attrs[name]:null;
    element.getBoundingClientRect=()=>({x:10,y:20,width:80,height:30,left:10,top:20,right:90,bottom:50});
    return element;
  };
  const button=makeElement("button",{}, {innerText:"Найти",textContent:"Найти",value:"",type:"button"});
  const search=makeElement("input",{type:"search",placeholder:"Поиск"}, {innerText:"",textContent:"",value:"Кукушка Кино",type:"search"});
  root.children=[button,search];
  const document={documentElement:root,querySelectorAll:()=>[button,search],getElementById:()=>null};
  const browserSnapshots=new Map();
  const fn=vm.runInNewContext("("+code+")",{
    activeSiteTarget:async()=>({id:"tab-1",url:"https://vk.ru/audios"}),
    edgeEvaluate:async(_target,expression)=>vm.runInNewContext(expression,{
      document,getComputedStyle:()=>({display:"block",visibility:"visible",opacity:"1"}),
      CSS:{escape:value=>value},innerWidth:1280,innerHeight:800,Array,Set,String,Math,Number
    }),
    browserSnapshots,crypto:{randomUUID:()=>"snapshot-1"},Date,Promise,Array,Set,String,Math,Number
  });
  const snapshot=await fn("current");
  assert.equal(snapshot.elements[0].text,"Найти");
  assert.equal(snapshot.elements[1].text,"Поиск");
  assert.equal(snapshot.elements[1].value,null);
  assert.notEqual(snapshot.elements[1].text,"Кукушка Кино");
});
test("text element match failure is typed and returns actionable fresh snapshot refs",async()=>{
  const code=extractFunction("clickBrowserElement",true);
  const attach=extractFunction("attachFreshSnapshot",true);
  const fresh={snapshotId:"fresh-snapshot",url:"https://vk.ru/audios",elements:[
    {ref:"e3",tag:"button",role:"",text:"Найти",ariaLabel:"",title:"",placeholder:"",disabled:false}
  ]};
  const attachFn=vm.runInNewContext("("+attach+")",{getBrowserSnapshot:async()=>fresh,Array,String});
  const fn=vm.runInNewContext("("+code+")",{
    activeSiteTarget:async()=>({id:"tab-1",url:"https://vk.ru/audios"}),
    edgeEvaluate:async()=>({ok:false,error:"Не найден элемент. Видимые доступные элементы: []"}),
    attachFreshSnapshot:attachFn,process:{env:{}},String,Error,JSON
  });
  await assert.rejects(fn("current","Найти",false),error=>{
    assert.equal(error.code,"ELEMENT_MATCH_FAILED");
    assert.equal(error.details.snapshotId,"fresh-snapshot");
    assert.equal(error.details.availableElements[0].ref,"e3");
    assert.match(error.message,/"ref":"e3"/);
    return true;
  });
});
test("expired and missing browser refs trigger a fresh snapshot",()=>{
  assert.match(source,/\["SNAPSHOT_EXPIRED","SNAPSHOT_STALE","REF_NOT_FOUND","STALE_REF","CLICK_BLOCKED","OVERLAY_STILL_PRESENT"\]\.includes\(error\.code\)/);
  assert.ok(source.includes("totalElements: fresh.elements.length"));
});

test("long research retains older site results in compact form",()=>{
  const compact=vm.runInNewContext("("+extractFunction("compactTranscript")+")",{
    normalizeTranscript:items=>items,
    MAX_TRANSCRIPT_CHARS:140000,
    MAX_TRANSCRIPT_MESSAGES:80
  });
  const messages=[{role:"system",content:"system"}];
  for(let i=0;i<40;i++){
    messages.push({role:"assistant",tool_calls:[{id:"call-"+i}],content:null});
    messages.push({role:"tool",tool_call_id:"call-"+i,content:"site "+i+" "+ "x".repeat(5000)});
    messages.push({role:"user",content:"research checkpoint "+i});
  }
  const result=compact(messages);
  const toolResults=result.filter(item=>item.role==="tool");
  assert.ok(toolResults.length>20);
  assert.ok(toolResults.some(item=>item.content.includes("старый результат инструмента сокращён")));
  assert.ok(toolResults.filter(item=>item.content.includes("старый результат инструмента сокращён")).every(item=>JSON.parse(item.content).truncated===true));
});

test("confirmed actions are recorded and repeated confirmed failures stop",()=>{
  const register=vm.runInNewContext("("+extractFunction("registerToolFailure")+")",{String,Number,Map,addDiagnosticLog:()=>{}});
  const record=vm.runInNewContext("("+extractFunction("recordConfirmedAction")+")",{Map,registerToolFailure:register});
  const state={actions:[],repeatedFailures:new Map(),consecutiveFailureCount:0,lastFailureKey:null,stopReason:""};
  record(state,"click_browser_element",{ok:true,data:{message:"Clicked and verified"}});
  assert.equal(state.actions[0].ok,true);
  assert.equal(state.actions[0].summary,"Clicked and verified");
  const failed={actions:[],repeatedFailures:new Map(),consecutiveFailureCount:0,lastFailureKey:null,stopReason:""};
  for(let i=0;i<3;i++)record(failed,"run_powershell",{ok:false,error:"PowerShell failed",code:"POWERSHELL_EXIT_1"});
  assert.equal(failed.consecutiveFailureCount,3);
  assert.match(failed.stopReason,/три раза подряд/);
});

test("Edge timeout recovery uses the actual DevToolsActivePort instead of hardcoded 9222",async()=>{
  const code=extractFunction("getEdgeRecoveryContext",true);
  const fn=vm.runInNewContext("("+code+")",{
    URL,AbortSignal:{timeout:ms=>({timeout:ms})},path,activeBrowserTargetId:"tab-1",
    puppeteerBrowser:null,puppeteerContext:null,activeEdgeUserDataDir:null,
    browserProfileSelection:{mode:"user"},EDGE_USER_DATA_DIR:"C:/Cosmos/Edge",
    currentEdgeLaunchConfig:()=>({userDataDir:"C:/Users/User1/AppData/Local/Microsoft/Edge/User Data"}),
    readEdgeDevToolsEndpoint:async()=>({port:9333,filePath:"C:/Users/User1/AppData/Local/Microsoft/Edge/User Data/DevToolsActivePort"}),
    isLocalTcpPortListening:async port=>port===9333
  });
  const result=await fn("tab-1",async(url,options)=>{
    assert.equal(url,"http://127.0.0.1:9333/json/list");
    assert.equal(options.signal.timeout,3000);
    return {ok:true,json:async()=>[
      {id:"tab-1",type:"page",title:"VK",url:"https://vk.com/audio?token=private#player"},
      {id:"tab-2",type:"page",title:"Other",url:"https://example.com/path?secret=hidden"},
      {id:"worker",type:"service_worker",title:"",url:""}
    ]};
  });
  assert.equal(result.cdpReachable,true);
  assert.equal(result.targetStillOpen,true);
  assert.equal(result.activeTargetId,"tab-1");
  assert.deepEqual(JSON.parse(JSON.stringify(result.tabs)),[
    {id:"tab-1",title:"VK",url:"https://vk.com/audio"},
    {id:"tab-2",title:"Other",url:"https://example.com/path"}
  ]);
  assert.match(source,/mayHaveCompleted: true, recovery: await getEdgeRecoveryContext\(target\.id\)/);
});
test("Edge timeout recovery reports an unavailable CDP endpoint safely",async()=>{
  const code=extractFunction("getEdgeRecoveryContext",true);
  const fn=vm.runInNewContext("("+code+")",{
    URL,AbortSignal:{timeout:()=>({})},path,activeBrowserTargetId:null,puppeteerBrowser:null,puppeteerContext:null,
    activeEdgeUserDataDir:null,browserProfileSelection:{mode:"user"},EDGE_USER_DATA_DIR:"C:/Cosmos/Edge",
    currentEdgeLaunchConfig:()=>({userDataDir:"C:/Edge/User Data"}),
    readEdgeDevToolsEndpoint:async()=>({port:9333,filePath:"C:/Edge User Data/DevToolsActivePort"}),
    isLocalTcpPortListening:async port=>port===9333?false:true
  });
  let fetchCalled=false;
  const result=await fn("missing",async()=>{fetchCalled=true;throw new Error("fetch must not run when CDP port is closed")});
  assert.equal(result.cdpReachable,false);
  assert.equal(result.targetStillOpen,false);
  assert.deepEqual(JSON.parse(JSON.stringify(result.tabs)),[]);
  assert.match(result.error,/CDP port 9333.*not listening/);
  assert.equal(fetchCalled,false);
});


test("stale browser refs remap only within the same origin and pathname",()=>{
  const same=vm.runInNewContext("("+extractFunction("sameBrowserPageIdentity")+")",{URL});
  assert.equal(same("https://vk.com/feed?from=old#top","https://vk.com/feed?from=new#bottom"),true);
  assert.equal(same("https://vk.com/feed","https://vk.com/video"),false);
  assert.equal(same("https://vk.com/feed","https://m.vk.com/feed"),false);
  assert.equal(same("not a url","https://vk.com/feed"),false);
  const click=source.slice(source.indexOf("async function clickBrowserRef"),source.indexOf("async function dismissBrowserOverlay"));
  assert.match(click,/freshSnapshot\.targetId===oldSnapshot\.targetId/);
  assert.match(click,/freshTarget\.id===oldSnapshot\.targetId/);
  assert.match(click,/sameBrowserPageIdentity\(oldSnapshot\.url,freshSnapshot\.url\)/);
  assert.match(click,/startsWith\("STALE_REF"\)/);
  assert.doesNotMatch(click,/startsWith\("REF_NOT_FOUND"\)/);
});

test("stale browser ref ranking requires one exact accessible-name match",()=>{
  const rank=vm.runInNewContext("("+extractFunction("rankStaleBrowserRef")+")");
  const old={tag:"button",role:"button",text:"Настройки",ariaLabel:"Настройки",name:"",title:"",placeholder:""};
  const unique=[
    {ref:"e1",tag:"button",role:"button",text:"Настройки",ariaLabel:"Настройки"},
    {ref:"e2",tag:"button",role:"button",text:"Другие настройки",ariaLabel:""}
  ];
  const result=rank(old,unique);
  assert.equal(result.element.ref,"e1");
  assert.equal(result.matchedBy.text,true);
  assert.equal(result.matchedBy.ariaLabel,true);
  assert.equal(rank(old,[...unique,{ref:"e3",tag:"button",role:"button",text:"Настройки",ariaLabel:"Настройки"}]),null);
  assert.equal(rank(old,[{ref:"e9",tag:"button",role:"button",text:"Параметры",ariaLabel:""}]),null);
});

test("stale browser ref ranking rejects split exact matches and weak score ties",()=>{
  const rank=vm.runInNewContext("("+extractFunction("rankStaleBrowserRef")+")");
  const old={tag:"button",role:"button",text:"Настройки",ariaLabel:"Settings",name:"",title:"",placeholder:""};
  const split=[
    {ref:"e1",tag:"button",role:"button",text:"Настройки",ariaLabel:""},
    {ref:"e2",tag:"button",role:"button",text:"Other",ariaLabel:"Settings"}
  ];
  assert.equal(rank(old,split),null);
  const weakTie=[
    {ref:"e1",tag:"button",role:"button",text:"Настройки",ariaLabel:""},
    {ref:"e2",tag:"button",role:"button",text:"Настройки",ariaLabel:""}
  ];
  assert.equal(rank(old,weakTie),null);
});

test("REF_NOT_FOUND is never fuzzy-remapped",()=>{
  const click=source.slice(source.indexOf("async function clickBrowserRef"),source.indexOf("async function dismissBrowserOverlay"));
  assert.match(click,/catch\(error\)\{throw await attachFreshSnapshot\(site,error\);\}/);
  assert.match(source,/error\.code="REF_NOT_FOUND"/);
  assert.match(source,/rankStaleBrowserRef\(entry,freshSnapshot\.elements\)/);
});

test("overlay close selection accepts exactly one explicit close control",()=>{
  const choose=vm.runInNewContext("("+extractFunction("selectUniqueOverlayCloseCandidate")+")");
  const one={id:"close"};
  assert.equal(choose([one]),one);
  assert.equal(choose([]),null);
  assert.equal(choose([one,{id:"another-close"}]),null);
  const dismiss=source.slice(source.indexOf("async function dismissBrowserOverlay"),source.indexOf("async function typeBrowserRef"));
  assert.match(dismiss,/закрыть окно\|close\|dismiss/);
  assert.doesNotMatch(dismiss,/cancel\|отмена/);
});

test("overlay disappearance verification requires an explicit gone or hidden result",async()=>{
  const code=extractFunction("overlayGone",true);
  const verify=vm.runInNewContext("("+code+")",{Promise});
  const gone=await verify({id:"tab"},"#overlay",async()=>({gone:true}),async()=>{});
  assert.equal(gone.gone,true);
  let calls=0;
  const still=await verify({id:"tab"},"#overlay",async()=>{calls++;return {gone:false,visible:true}},async()=>{});
  assert.equal(still.gone,false);
  assert.equal(calls,4);
  const malformed=await verify({id:"tab"},"#overlay",async()=>({}),async()=>{});
  assert.equal(malformed.gone,false);
  assert.equal(malformed.checkFailed,true);
});

test("overlay dismissal uses Escape only as fallback and verifies before invalidating snapshots",()=>{
  const dismiss=source.slice(source.indexOf("async function dismissBrowserOverlay"),source.indexOf("async function typeBrowserRef"));
  assert.match(dismiss,/if\(inspected&&inspected\.ok\)/);
  assert.match(dismiss,/Input\.dispatchKeyEvent/);
  assert.match(dismiss,/const verdict=await overlayGone\(target,selector\)/);
  assert.match(dismiss,/OVERLAY_STILL_PRESENT/);
  const closeVerify=dismiss.indexOf("const verdict=await overlayGone(target,selector)");
  const closeFail=dismiss.indexOf("if(!verdict.gone)",closeVerify);
  const closeClear=dismiss.indexOf("for(const [id,snapshot] of browserSnapshots)",closeFail);
  const escapeVerify=dismiss.indexOf("const verdict=await overlayGone(target,selector)",closeFail+1);
  const escapeFail=dismiss.indexOf("if(!verdict.gone)",escapeVerify);
  const escapeClear=dismiss.indexOf("for(const [id,snapshot] of browserSnapshots)",escapeFail);
  assert.ok(closeVerify>=0&&closeFail>closeVerify&&closeClear>closeFail);
  assert.ok(escapeVerify>closeFail&&escapeFail>escapeVerify&&escapeClear>escapeFail);
  assert.match(source,/error\.code="OVERLAY_STILL_PRESENT"/);
});

test("overlay root diagnostics prefer semantic or covering positioned ancestors",()=>{
  const helper=extractFunction("browserOverlaySelectorInPage");
  assert.match(helper,/semanticSelector/);
  assert.match(helper,/positioned/);
  assert.match(helper,/coversPoint/);
  assert.ok(helper.includes('style.position==="fixed"||style.position==="absolute"'));
  assert.ok(source.includes("overlay:overlayResolver?overlayResolver(top,x,y):null"));
});

test("both browser click tools return a safe overlay selector for recovery",()=>{
  const refClick=source.slice(source.indexOf("async function clickBrowserRef"),source.indexOf("async function dismissBrowserOverlay"));
  const textClick=source.slice(source.indexOf("async function clickBrowserElement"),source.indexOf("async function typeBrowserText"));
  assert.ok(refClick.includes("browserOverlaySelectorInPage.toString()"));
  assert.ok(textClick.includes("browserOverlaySelectorInPage.toString()"));
  assert.match(source,/name: "dismiss_browser_overlay"/);
  assert.match(source,/name === "dismiss_browser_overlay"/);
});

test("overlay-still-present errors attach a fresh snapshot",()=>{
  assert.match(source,/OVERLAY_STILL_PRESENT"\]\.includes\(error\.code\)/);
  assert.match(source,/method:"closeButton"/);
  assert.match(source,/method:"Escape"/);
});

test("confirmation controls stay visible in the tools panel and remain disabled without a pending action",()=>{
  const html=fs.readFileSync(path.join(__dirname,"index.html"),"utf8");
  const panel=html.slice(html.indexOf('id="confirmationPanel"')-300,html.indexOf('id="confirmationPanel"')+900);
  assert.match(panel,/class="confirmation-panel"/);
  assert.match(panel,/id="confirmAction"[^>]*disabled/);
  assert.match(panel,/id="cancelAction"[^>]*disabled/);
  assert.match(panel,/только для отправки, изменения или удаления/);
  assert.equal((html.match(/id="confirmationPanel"/g)||[]).length,1);
  assert.match(html,/\.confirmation-panel\{[^}]*display:flex/);
  assert.match(html,/function showConfirmation\(pending\)[\s\S]*?disabled=false/);
  const resolve=html.slice(html.indexOf("async function resolveConfirmation"),html.indexOf("async function loadJournal"));
  assert.match(resolve,/catch\(e\)[\s\S]*?disabled=false/);
  assert.doesNotMatch(resolve,/catch\(e\)[\s\S]*?hideConfirmation\(\)/);
});

test("confirmation endpoint validates before consuming pending action and allows browser element confirmation",()=>{
  const routeStart=source.indexOf('url.pathname === "/api/assistant/confirm"');
  const routeEnd=source.indexOf('return send(res, 404, { error: "Маршрут не найден." })',routeStart);
  const route=source.slice(routeStart,routeEnd);
  const validate=route.indexOf("confirmableTools.includes(pending.name)");
  const consume=route.indexOf("pendingConfirmations.delete(id)",validate);
  assert.ok(validate>=0&&consume>validate);
  assert.match(route,/body\.decision !== "confirm" && body\.decision !== "cancel"/);
  assert.match(route,/"click_browser_element"/);
});

test("ordinary browser navigation and clicks use the role-aware risk classifier",()=>{
  const refClick=source.slice(source.indexOf("async function clickBrowserRef"),source.indexOf("async function dismissBrowserOverlay"));
  const textClick=source.slice(source.indexOf("async function clickBrowserElement"),source.indexOf("async function typeBrowserText"));
  assert.match(refClick,/riskClassifier\?riskClassifier\(el\)/);
  assert.match(textClick,/riskClassifier\?riskClassifier\(el\)/);
  assert.match(source,/function isRiskyBrowserActionElement\(el\)/);
  assert.match(refClick,/code:"CONFIRMATION_REQUIRED"/);
  assert.match(textClick,/code:"CONFIRMATION_REQUIRED"/);
});

test("overwriting existing documents and project files requires confirmation; new files do not",async()=>{
  const code=extractFunction("requireOverwriteConfirmation",true);
  const existingFs={promises:{lstat:async()=>({isSymbolicLink:()=>false,isFile:()=>true})}};
  const missingFs={promises:{lstat:async()=>{const error=new Error("missing");error.code="ENOENT";throw error;}}};
  const existing=vm.runInNewContext("("+code+")",{safePath:value=>value,fs:existingFs,Error});
  const missing=vm.runInNewContext("("+code+")",{safePath:value=>value,fs:missingFs,Error});
  await assert.rejects(()=>existing("C:/Ai/existing.docx",false,"документа"),/требует отдельного подтверждения/);
  await existing("C:/Ai/existing.docx",true,"документа");
  await missing("C:/Ai/new.docx",false,"документа");
  assert.match(source,/old && confirmed !== true/);
  assert.match(source,/writeProjectFile\(args\.path, args\.content, userConfirmed\)/);
  assert.match(source,/createOrEditDocument\(args\.path, args\.title, args\.content, args\.format, userConfirmed\)/);
  assert.match(source,/createSpreadsheet\(args\.path, args\.title, args\.sheets, userConfirmed\)/);
  assert.match(source,/createPresentation\(args\.path, args\.title, args\.slides, userConfirmed\)/);
  assert.match(source,/"write_project_file", "save_generated_image", "create_or_edit_document", "create_presentation", "create_spreadsheet"/);
});

test("confirmation uses structured CONFIRMATION_REQUIRED and ten-minute expiry",()=>{assert.match(source,/error.code === "CONFIRMATION_REQUIRED"/);assert.match(source,/expiresAt: Date.now\(\) \+ 10 \* 60 \* 1000/);assert.match(source,/code: "CONFIRMATION_EXPIRED"/);});
test("server summary is generated by Bridge and verifies files independently",()=>{assert.match(source,/async function buildServerSummary/);assert.match(source,/serverSummary: await buildServerSummary/);assert.match(source,/invalid_openxml_signature/);assert.match(source,/evidencePolicy/);});



test("browser click emits structured confirmation code",()=>{assert.match(source,/code:"CONFIRMATION_REQUIRED",confirmationRequired:true/);});

test("screen click preflight uses Windows UI Automation with MSAA fallback and captures confirmed clicks",()=>{assert.match(source,/WindowFromPoint/);assert.match(source,/AutomationElement\]::FromPoint/);assert.match(source,/AccessibleObjectFromPoint/);assert.match(source,/accessibilityApi/);assert.match(source,/function classifyScreenPointRisk/);assert.match(source,/screen_audit_capture/);});
test("generated image save accepts latest verified UUID image and still verifies its signature",()=>{assert.match(source,/async function saveGeneratedImage/);assert.match(source,/save_generated_image/);assert.match(source,/sourceName=latest/);assert.match(source,/selectedLatest\?"latest":"exact"/);assert.match(source,/Копия изображения не прошла проверку формата и размера/);});

test("buildServerSummary is top-level and callable from runAssistantTurn",()=>{assert.ok(source.indexOf("async function buildServerSummary(")<source.indexOf("function appendToolResult("));});

test("screen risk classifier requires confirmation for a messenger send button regardless of neutral purpose",()=>{const fn=vm.runInNewContext("("+extractFunction("classifyScreenPointRisk")+")");const result=fn({processName:"Telegram",windowTitle:"Telegram",role:"button",name:"Send"},"checking window title");assert.equal(result.required,true);});
test("screen risk classifier defaults unknown UIA role to confirmation",()=>{const fn=vm.runInNewContext("("+extractFunction("classifyScreenPointRisk")+")");assert.equal(fn({processName:"msedge",role:"unknown",name:""},"checking title").required,true);});
test("screen risk classifier allows neutral navigation in a known browser",()=>{const fn=vm.runInNewContext("("+extractFunction("classifyScreenPointRisk")+")");assert.equal(fn({processName:"msedge",role:"link",name:"Open report"},"checking title").required,false);});
test("server summary counts directory listings and document reads as file operations",async()=>{
 const fn=vm.runInNewContext("("+extractFunction("buildServerSummary",true)+")",{
  fs:{promises:{stat:async()=>{throw new Error("unexpected file stat");}}},
  path,Buffer,MAX_TOOL_ROUNDS:100
 });
 const result=await fn({
  actions:[
   {name:"list_directory",ok:true},
   {name:"read_pc_document",ok:true},
   {name:"read_pc_document",ok:true}
  ],
  files:[],toolCallsUsed:3,toolBudget:100
 },[]);
 assert.equal(result.files.calls,3);
 assert.equal(result.files.successfulCalls,3);
 assert.equal(result.files.verified,2);
 assert.equal(result.files.unverified,0);
});
test("server summary marks a successful tool response with a missing file as unverified",async()=>{const fn=vm.runInNewContext("("+extractFunction("buildServerSummary",true)+")",{fs:{promises:{stat:async()=>{const e=new Error("missing");e.code="ENOENT";throw e;}}},path,Buffer,MAX_TOOL_ROUNDS:100});const result=await fn({actions:[{name:"create_or_edit_document",ok:true}],files:[{path:"C:/missing.docx",name:"missing.docx"}],toolCallsUsed:1,toolBudget:100},[]);assert.equal(result.files.successfulCalls,1);assert.equal(result.files.verified,0);assert.equal(result.files.unverified,1);assert.equal(result.files.items[0].verified,false);});
test("screen click confirmation ignores model-supplied confirmed argument",()=>{assert.match(source,/clickScreenPoint\(args\.x, args\.y, args\.button, args\.description, userConfirmed, expectedScreenTarget\)/);assert.doesNotMatch(source,/clickScreenPoint\([^;]*args\.confirmed/);});

test("confirmationRequired helper is module-scoped for all risk gates",()=>{assert.ok(source.indexOf("function confirmationRequired(")<source.indexOf("function send("));assert.match(source,/error\.code = "CONFIRMATION_REQUIRED"/);});

test("confirmed screen click must still target the same HWND and UIA element",()=>{assert.match(source,/expectedScreenTarget = context\.expectedScreenTarget/);assert.match(source,/String\(expectedTarget\.hwnd\)===String\(targetInfo\.hwnd\)/);assert.match(source,/CONFIRMATION_TARGET_CHANGED/);assert.match(source,/confirmationDetails: error\.details/);});

test("screen target fingerprint includes the HWND returned by WindowFromPoint",()=>{assert.match(source,/hwnd=\[int64\]\$hwnd/);assert.match(source,/expectedTarget\.hwnd\)===String\(targetInfo\.hwnd/);});

test("browser risk classifier requires a button role and a concrete action label",()=>{const fn=vm.runInNewContext("("+extractFunction("isRiskyBrowserActionElement")+")");const el=(tag,role,label,type="")=>({tagName:tag,type,innerText:label,textContent:label,title:"",value:"",form:null,getAttribute:n=>n==="role"?role:null,matches:()=>false,closest:()=>null});assert.equal(fn(el("a","link","Delete account")),false);assert.equal(fn(el("button","button","Deleted messages")),false);assert.equal(fn(el("button","button","Send application")),true);assert.equal(fn(el("button","button","Apply filter")),false);assert.equal(fn(el("button","button","Confirm")),false);assert.equal(fn(el("button","button","Save")),true);assert.equal(fn(el("button","button","Remove item")),true);assert.equal(fn(el("button","button","Confirm order")),true);});
test("risk gates throw structured confirmation codes for shell, window and messaging actions",()=>{assert.match(source,/throw confirmationRequired\("Сценарий может удалять/);assert.match(source,/throw confirmationRequired\("Команда может удалять/);assert.match(source,/throw confirmationRequired\("Закрытие окна/);assert.match(source,/throw confirmationRequired\("Нуждается в отдельном подтверждении отправки/);});

test("server summary separates created and changed files using backup evidence",async()=>{const fn=vm.runInNewContext("("+extractFunction("buildServerSummary",true)+")",{fs:{promises:{stat:async p=>({isFile:()=>true,size:12}) ,open:async()=>({read:async()=>{},close:async()=>{}})}},path,Buffer,MAX_TOOL_ROUNDS:100});const result=await fn({actions:[{name:"write_project_file",ok:true}],files:[{path:"C:/new.txt",name:"new.txt",operation:"created"},{path:"C:/old.txt",name:"old.txt",operation:"changed"}],toolCallsUsed:2,toolBudget:100},[]);assert.equal(result.created.calls,1);assert.equal(result.changed.calls,1);assert.equal(result.created.verified,1);assert.equal(result.changed.verified,1);});

test("browser submit buttons in search forms remain non-risky",()=>{const fn=vm.runInNewContext("("+extractFunction("isRiskyBrowserActionElement")+")");const form={action:"https://site.test/search",method:"post",getAttribute:()=>"",querySelector:()=>null};const el={tagName:"BUTTON",type:"submit",innerText:"Search",textContent:"Search",title:"",value:"",form,getAttribute:()=>"",matches:()=>true,closest:()=>form};assert.equal(fn(el),false);});

test("expired confirmations are periodically pruned from pendingConfirmations",()=>{const fn=vm.runInNewContext("("+extractFunction("pruneExpiredConfirmations")+")",{Date});const pending=new Map([["old",{name:"x",createdAt:0,expiresAt:5}],["fresh",{name:"y",createdAt:8,expiresAt:20}]]),expired=new Map();const removed=fn(10,pending,()=>{},expired);assert.equal(removed,1);assert.equal(pending.has("old"),false);assert.equal(pending.has("fresh"),true);assert.equal(expired.get("old"),10);assert.match(source,/setInterval\(\(\)=>pruneExpiredConfirmations\(\),60_000\)/);});

test("expired confirmation tombstones preserve HTTP 410 after timed cleanup",()=>{const route=source.slice(source.indexOf('url.pathname === "/api/assistant/confirm"'),source.indexOf('url.pathname === "/api/assistant/open-generated-image"'));assert.match(route,/expiredConfirmations\.has\(id\)[\s\S]*?410[\s\S]*?CONFIRMATION_EXPIRED/);assert.match(source,/expiredMap\.set\(id,now\)/);});

test("budget extension count is tracked for server summary",()=>{assert.match(source,/budgetExtensions: 0/);assert.match(source,/state\.budgetExtensions = Number\(state\.budgetExtensions \|\| 0\) \+ 1/);assert.match(source,/extensions:Number\(state&&state\.budgetExtensions\|\|0\)/);});


test("GigaChat text2image structured fail is classified without guessing a cause",()=>{
  const fn=vm.runInNewContext("("+extractFunction("parseImageGenerationFailure")+")");
  const failed=fn('{"status":"fail"}');
  assert.equal(failed.status,"fail");
  assert.match(failed.message,/без описания причины/);
  assert.equal(fn('{"status":"success","message":"image ready"}'),null);
  assert.equal(fn('{"success":true,"message":"ok"}'),null);
  assert.equal(fn('{"success":false,"error":{"code":"QUOTA","message":"quota exceeded"}}').code,"QUOTA");
  assert.equal(fn("обычный текст ответа"),null);
});

test("image provider diagnostics redact bearer tokens and retain only error fields",()=>{
  const fn=vm.runInNewContext("("+extractFunction("imageResponseErrorDetails")+")");
  const result=fn('{"error":{"code":"AUTH","message":"Bearer abc.def expired"}}');
  assert.equal(result.code,"AUTH");
  assert.equal(result.message,"Bearer [скрыто] expired");
  assert.doesNotMatch(JSON.stringify(result),/abc\.def/);
});

test("GigaChat image download diagnostics distinguish stages and validate actual JPEG/PNG signatures",()=>{
  assert.match(source,/image_generation_result_received/);
  assert.match(source,/stage:"provider_result"/);
  assert.match(source,/stage:"download"/);
  assert.match(source,/stage:"download_validation"/);
  assert.match(source,/stage:"local_save"/);
  assert.match(source,/INVALID_IMAGE_SIGNATURE/);
  assert.match(source,/storedInternally:true/);
  assert.match(source,/extension=png\?"png":"jpg"/);
});

test("image summary distinguishes internal generation from user-folder save",()=>{
  assert.match(source,/savedToTarget:true/);
  assert.match(source,/savedToTarget:x\.savedToTarget===true/);
  assert.match(source,/saved:imageItems\.filter\(x=>x\.savedToTarget===true&&x\.verified===true\)\.length/);
});


test("screen click risk ignores model-supplied purpose and uses only inspected target",()=>{
 const fn=vm.runInNewContext("("+extractFunction("classifyScreenPointRisk")+")");
 const target={processName:"msedge",windowTitle:"VK",role:"button",name:"Open music"};
 assert.equal(fn(target,"delete everything").required,false);
 assert.equal(fn(target,"send payment").required,false);
 assert.equal(fn({...target,name:"Send message"},"checking title").required,true);
 assert.equal(fn({...target,role:"link",name:"Delete account"},"checking title").required,false);
 assert.equal(fn({processName:"bank.exe",windowTitle:"Bank",role:"button",name:"Continue"},"read-only").required,true);
});

test("confirmation queue relies on typed code, never message wording",()=>{
 const block=source.slice(source.indexOf("const messageText = error.message"),source.indexOf("const confirmationId",source.indexOf("const messageText = error.message")));
 assert.match(block,/error\.code === "CONFIRMATION_REQUIRED"/);
 assert.doesNotMatch(block,/требует|нуждается|подтверждения/);
});

test("generated image is retained in server state and included in file evidence",()=>{
 assert.match(source,/state\.images=\(state\.images\|\|\[\]\)\.concat\(images\)/);
 assert.match(source,/kind:"generated_image"/);
 assert.match(source,/state\.files=\(state\.files\|\|\[\]\)\.concat\(finalImages\.map/);
 assert.match(source,/save_generated_image/);
});

test("GigaChat image download refreshes an expired bearer token once after HTTP 401",()=>{
 assert.match(source,/if\(response\.status!==401\|\|authAttempt===1\)break/);
 assert.match(source,/gigaAccessToken="";gigaAccessTokenExpiresAt=0/);
 assert.match(source,/gigachat_token_refresh/);
});

test("model transport failure skips a second finalization request",()=>{
 const start=source.indexOf("async function runAssistantTurn(");
 const end=source.indexOf("\nconst server",start+1);
 const turn=source.slice(start,end);
 assert.match(turn,/state\.modelRequestFailed = true/);
 assert.match(turn,/if\(state\.modelRequestFailed\)/);
 assert.match(turn,/Повторный запрос для генерации отчёта не отправлялся/);
 assert.ok(turn.indexOf("if(state.modelRequestFailed)")<turn.indexOf("const finalTranscript = compactTranscript"));
});

test("GigaChat provider retries only transient connection failures",()=>{
 const fn=vm.runInNewContext("("+extractFunction("isRetryableProviderConnectionError")+")",{
  getErrorCauseChain:error=>({nativeCode:error.nativeCode||error.code||error.cause?.code||null})
 });
 assert.equal(fn({nativeCode:"UND_ERR_CONNECT_TIMEOUT"}),true);
 assert.equal(fn({code:"UND_ERR_SOCKET"}),true);
 assert.equal(fn({code:"ETIMEDOUT"}),true);
 assert.equal(fn({code:"ECONNRESET"}),true);
 assert.equal(fn({code:"ECONNREFUSED"}),false);
 assert.equal(fn({code:"ENOTFOUND"}),false);
 assert.equal(fn({code:"EAI_AGAIN"}),false);
 const request=source.slice(source.indexOf("async function requestProvider"),source.indexOf("function normalizeTranscript"));
 assert.match(request,/fetchWithNetworkRetry\(/);
 assert.doesNotMatch(request,/networkAttempt/);
 assert.match(source,/new Agent\(\{ connect: \{ timeout: 30_000 \} \}\)/);
 assert.match(source,/waitMs = 2500/);
});

test("fetchWithNetworkRetry retries a connect timeout once with the Undici dispatcher",async()=>{
 const logs=[],waits=[],calls=[];
 const fn=vm.runInNewContext("("+extractFunction("fetchWithNetworkRetry",true)+")",{
  getErrorCauseChain:error=>({nativeCode:error.cause?.code||error.code||null,chain:[]}),
  isRetryableProviderConnectionError:error=>["UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ECONNRESET","ETIMEDOUT"].includes(error.cause?.code||error.code),
  addDiagnosticLog:(event,data)=>logs.push({event,data}),
  modelConfig:{provider:"gigachat",model:"GigaChat-3-Ultra"}
 });
 const dispatcher={id:"test-agent"};
 let attempts=0;
 const response={ok:true,status:200};
 const result=await fn("https://api.giga.chat/chat/completions",{method:"POST"},1,async(url,options)=>{
  calls.push({url,options});
  attempts++;
  if(attempts===1)throw Object.assign(new TypeError("fetch failed"),{cause:{code:"UND_ERR_CONNECT_TIMEOUT"}});
  return response;
 },()=>dispatcher,async ms=>waits.push(ms));
 assert.equal(result,response);
 assert.equal(attempts,2);
 assert.equal(calls[0].options.dispatcher,dispatcher);
 assert.equal(calls[1].options.dispatcher,dispatcher);
 assert.deepEqual(waits,[2500]);
 assert.equal(logs.length,1);
 assert.equal(logs[0].event,"provider_network_retry");
 assert.equal(logs[0].data.maxAttempts,2);
});

test("provider Undici Agent is a module-scoped singleton",()=>{
 let creations=0;
 const fn=vm.runInNewContext("(()=>{let providerFetchDispatcher=null;"+extractFunction("getProviderFetchDispatcher")+";return getProviderFetchDispatcher;})()",{
  require:name=>{assert.equal(name,"undici");return {Agent:class{constructor(options){creations++;this.options=options;}}};}
 });
 const first=fn(),second=fn();
 assert.equal(first,second);
 assert.equal(creations,1);
 assert.deepEqual(JSON.parse(JSON.stringify(first.options)),{connect:{timeout:30000}});
});

test("requestProvider rejects GigaChat functions with a system-only transcript before authorization or fetch",async()=>{
  let authorizationCalls=0,fetchCalls=0;
  const logs=[];
  const requestFn=extractFunction("requestProvider",true);
  const fn=vm.runInNewContext("("+requestFn+")",{
    modelConfig:{provider:"gigachat",model:"GigaChat-3-Ultra"},
    normalizeGigaChatTranscript:messages=>messages,
    addDiagnosticLog:(event,data)=>logs.push({event,data}),
    providerAuthorization:async()=>{authorizationCalls++;return "token";},
    fetch:async()=>{fetchCalls++;throw new Error("must not fetch");},
    String,Error
  });
  await assert.rejects(fn([{role:"system",content:"system only"}],true),error=>{
    assert.equal(error.code,"GIGACHAT_TRANSCRIPT_MISSING_USER_OR_FUNCTION");
    assert.match(error.message,/последний запрос пользователя/);
    return true;
  });
  assert.equal(authorizationCalls,0);
  assert.equal(fetchCalls,0);
  assert.equal(logs[0].event,"provider_request_rejected");
  assert.equal(logs[0].data.messageRoles[0],"system");
});
test("requestProvider composes HTTP 401 refresh with a subsequent network retry",async()=>{
 const logs=[],calls=[];
 let authCalls=0,fetchCalls=0;
 const response=(status,body)=>({
  status,ok:status>=200&&status<300,text:async()=>JSON.stringify(body),
  headers:{get:()=>null}
 });
 const context={
  modelConfig:{provider:"gigachat",model:"GigaChat-3-Ultra"},
  providerAuthorization:async()=>++authCalls===1?"initial-token":"refreshed-token",
  providerUrl:()=>"https://api.giga.chat/chat/completions",
  normalizeGigaChatTranscript:messages=>messages,
  summarizeProviderRequest:()=>({messageCount:1}),
  LOCAL_FUNCTIONS:[],AbortSignal,Buffer,Date,JSON,String,Number,Promise,
  gigaAccessToken:"cached",gigaAccessTokenExpiresAt:999999,
  getErrorCauseChain:error=>({nativeCode:error.cause?.code||error.code||null,chain:[]}),
  isRetryableProviderConnectionError:error=>["UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","ECONNRESET","ETIMEDOUT"].includes(error.cause?.code||error.code),
  getProviderFetchDispatcher:()=>({id:"shared-agent"}),
  setTimeout:fn=>{fn();return 0;},
  addDiagnosticLog:(event,data)=>logs.push({event,data}),
  imageResponseErrorDetails:()=>({message:"provider error"}),
  parseImageGenerationFailure:()=>null
 };
 const fetchImpl=async(url,options)=>{
  calls.push({url,authorization:options.headers.Authorization});
  fetchCalls++;
  if(fetchCalls===1)return response(401,{error:{message:"expired"}});
  if(fetchCalls===2)throw Object.assign(new TypeError("fetch failed"),{cause:{code:"UND_ERR_CONNECT_TIMEOUT"}});
  return response(200,{model:"GigaChat-3-Ultra",choices:[{message:{content:"ok"}}],usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}});
 };
 const fetchFn=extractFunction("fetchWithNetworkRetry",true);
 const requestFn=extractFunction("requestProvider",true);
 const run=vm.runInNewContext("(async()=>{const fetchWithNetworkRetry=("+fetchFn+");const requestProvider=("+requestFn+");return await requestProvider([{role:'user',content:'test'}],false);})()",{...context,fetch:fetchImpl});
 const result=await run;
 assert.equal(result.choices[0].message.content,"ok");
 assert.equal(authCalls,2);
 assert.equal(fetchCalls,3);
 assert.equal(calls[0].authorization,"initial-token");
 assert.equal(calls[1].authorization,"Bearer refreshed-token");
 assert.equal(calls[2].authorization,"Bearer refreshed-token");
 assert.ok(logs.some(item=>item.event==="gigachat_token_refresh"));
 assert.equal(logs.filter(item=>item.event==="provider_network_retry").length,1);
});

test("fetchWithNetworkRetry does not retry non-connection errors",async()=>{
 let attempts=0;
 const fn=vm.runInNewContext("("+extractFunction("fetchWithNetworkRetry",true)+")",{
  getErrorCauseChain:error=>({nativeCode:error.code||null,chain:[]}),
  isRetryableProviderConnectionError:error=>error.code==="UND_ERR_CONNECT_TIMEOUT",
  addDiagnosticLog:()=>{},
  modelConfig:{provider:"gigachat",model:"test"}
 });
 await assert.rejects(fn("https://api.giga.chat",{method:"POST"},1,async()=>{attempts++;throw Object.assign(new Error("bad request"),{code:"ERR_INVALID_ARG_TYPE"});},()=>({}),async()=>{}),/bad request/);
 assert.equal(attempts,1);
});

test("network failures have stable DNS, timeout, connection and HTTP classifications",()=>{
 const fn=vm.runInNewContext("("+extractFunction("classifyNetworkFailure")+")");
 assert.equal(fn({code:"ENOTFOUND",message:"dns"}).code,"DNS_RESOLUTION_FAILED");
 assert.equal(fn({code:"DNS_RESOLUTION_FAILED",details:{nativeCode:"ENOTFOUND"},message:"dns"}).nativeCode,"ENOTFOUND");
 assert.equal(fn({code:"DNS_RESOLUTION_FAILED",message:"dns retries exhausted"}).code,"DNS_RESOLUTION_FAILED");
 assert.equal(fn({message:"fetch failed",cause:{code:"EAI_AGAIN"}}).code,"DNS_RESOLUTION_FAILED");
 assert.equal(fn({code:"ETIMEDOUT",message:"timeout"}).code,"NETWORK_TIMEOUT");
 assert.equal(fn({code:"ECONNRESET",message:"reset"}).code,"NETWORK_CONNECTION_FAILED");
 assert.equal(fn({message:"Страница вернула HTTP 503."}).code,"REMOTE_SERVER_ERROR");
 assert.equal(fn({message:"Страница вернула HTTP 404."}).code,"REMOTE_CLIENT_ERROR");
});


test("stale input remap requires unique exact placeholder or field name",()=>{
 const fn=vm.runInNewContext("("+extractFunction("rankStaleBrowserRef")+")");
 const old={tag:"input",role:"textbox",text:"",ariaLabel:"",placeholder:"Search VK",name:"q"};
 const one=[{tag:"input",role:"textbox",text:"",ariaLabel:"",placeholder:"Search VK",name:"q",ref:"new1"}];
 assert.equal(fn(old,one).element.ref,"new1");
 assert.equal(fn(old,[...one,{...one[0],ref:"new2"}]),null);
 assert.equal(fn({...old,placeholder:"",name:""},[{...one[0],placeholder:"Different",name:"different",ref:"x"}]),null);
});

test("typeBrowserRef has bounded same-tab same-page stale remap and read-back verification",()=>{
 const fn=source.slice(source.indexOf("async function typeBrowserRef"),source.indexOf("async function pressBrowserKey"));
 assert.match(fn,/attemptedRemap=false/);
 assert.match(fn,/rankStaleBrowserRef\(entry,freshSnapshot\.elements\)/);
 assert.match(fn,/freshTarget\.id===oldSnapshot\.targetId/);
 assert.match(fn,/sameBrowserPageIdentity\(oldSnapshot\.url,freshTarget\.url\)/);
 assert.match(fn,/readBack===text/);
});

test("relative paths resolve inside the first allowed working root",()=>{
 const fn=vm.runInNewContext("("+extractFunction("safePath")+")",{path,searchRoots:()=>["/safe/work"],activeWorkingRoot:null,isInsideSearchRoots:()=>false});
 assert.equal(fn("reports/test.docx"),path.resolve("/safe/work","reports/test.docx"));
 assert.equal(fn("/safe/work/absolute.txt"),path.resolve("/safe/work/absolute.txt"));
 const activeFn=vm.runInNewContext("("+extractFunction("safePath")+")",{path,searchRoots:()=>["/safe/work"],activeWorkingRoot:"/safe/custom",isInsideSearchRoots:()=>true});
 assert.equal(activeFn("reports/test.docx"),path.resolve("/safe/custom","reports/test.docx"));
});

test("file format is validated from magic bytes, not extension alone",()=>{
 const detect=vm.runInNewContext("("+extractFunction("detectFileSignature")+")",{Buffer});
 const validate=vm.runInNewContext("("+extractFunction("validateFileSignature")+")",{Buffer,Error,detectFileSignature:detect});
 assert.equal(detect(Buffer.from([0x50,0x4b,0x03,0x04])),"zip");
 assert.equal(detect(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1])),"ole");
 assert.equal(detect(Buffer.from("%PDF-1.7")),"pdf");
 assert.equal(detect(Buffer.from([0x7b,0x5c,0x72,0x74,0x66,0x31])),"rtf");
 assert.throws(()=>validate(Buffer.from("plain text"),".docx"),e=>e.code==="FILE_SIGNATURE_MISMATCH");
 assert.equal(validate(Buffer.from("%PDF-1.7"),".pdf"),"pdf");
});

test("search engine failures expose classified status instead of generic fetch failed",()=>{
 assert.match(source,/web_search_engine_failed/);
 assert.match(source,/httpClass:response\.status>=500\?"REMOTE_SERVER_ERROR"/);
 assert.match(source,/nativeCode:failure\.nativeCode/);
});


test("GigaChat chat completion retries once with a refreshed token after HTTP 401",()=>{
 const fn=source.slice(source.indexOf("async function requestProvider"),source.indexOf("function normalizeTranscript"));
 assert.match(fn,/response\.status!==401\|\|authAttempt===1/);
 assert.match(fn,/stage:"chat_completion",reason:"HTTP_401"/);
 assert.match(fn,/stage:"authorization_retry"/);
});

test("tool budget defaults to 100 and remains capped at 100",()=>{
 assert.match(source,/const DEFAULT_TOOL_BUDGET = 100/);
 const fn=vm.runInNewContext("("+extractFunction("normalizeToolBudget")+")",{Number,Math,DEFAULT_TOOL_BUDGET:100,MAX_TOOL_BUDGET:100});
 assert.equal(fn(undefined),100);
 assert.equal(fn(150),100);
 assert.equal(fn(75),75);
});


test("Office COM failures return a clear missing-application code",()=>{
 assert.match(source,/OFFICE_NOT_INSTALLED/);
 assert.match(source,/Microsoft Office \(Word, Excel или PowerPoint\) не установлено/);
 assert.match(source,/80040154\|class not registered/);
});


test("browser navigation waits for at least 500ms of resource quiet after DOM readiness",async()=>{
 const fn=vm.runInNewContext("("+extractFunction("waitForPageNetworkQuiet",true)+")",{Date,Promise});
 const result=await fn({id:"tab"},500,4000,async()=>({readyState:"complete",quietForMs:620,resources:8}),async()=>{});
 assert.equal(result.quiet,true);
 assert.equal(result.resources,8);
 assert.ok(source.includes("waitForPageNetworkQuiet(target, 500, 4000)"));
 assert.match(source,/browser_network_quiet_timeout/);
});


test("diagnostic journal retains sanitized provider error messages without logging secrets",()=>{
 const fn=vm.runInNewContext("("+extractFunction("safeLogValue")+")");
 const result=fn({message:"HTTP 429 quota exceeded Bearer abc.def api_key=sk-secret password=hunter2",content:"private response body"});
 assert.match(result.message,/HTTP 429 quota exceeded/);
 assert.doesNotMatch(result.message,/abc\.def|sk-secret|hunter2/);
 assert.match(result.message,/Bearer \[скрыто\]/);
 assert.match(result.message,/api_key=\[скрыто\]/);
 assert.match(result.content,/содержимое скрыто/);
});


test("server summary separates generated images, target saves and model rounds from tool calls",()=>{
 assert.match(source,/modelRounds:Number\(state&&state\.modelRounds\|\|0\)/);
 assert.match(source,/modelRoundLimit:MAX_TOOL_ROUNDS/);
 assert.match(source,/buildServerSummary\(state,\[\]\)/);
 const ui=fs.readFileSync(path.join(__dirname,"index.html"),"utf8");
 assert.match(ui,/сохранено в папку пользователя.*im\.saved/);
 assert.match(ui,/раунды модели.*b\.modelRounds.*b\.modelRoundLimit/);
 assert.doesNotMatch(ui,/сохранено\/проверено.*im\.verified/);
});


test("server summary independently checks JPEG and PNG file signatures",()=>{
 assert.match(source,/invalid_image_signature/);
 assert.match(source,/head\[0\]===255&&head\[1\]===216&&head\[2\]===255/);
 assert.match(source,/Buffer\.from\(\[137,80,78,71,13,10,26,10\]\)/);
});


test("provider built-in text2image does not inflate local tool or file-operation totals",()=>{
 assert.match(source,/const actualToolActions=actions\.filter\(a=>a\.name!=="text2image"\)/);
 const start=source.indexOf("async function buildServerSummary");
 const end=source.indexOf("function appendToolResult",start);
 const summary=source.slice(start,end);
 assert.match(summary,/const fileActions=actions\.filter\(a=>\["create_or_edit_document","create_presentation","create_spreadsheet","write_project_file","show_text_in_notepad","save_generated_image","list_directory","read_pc_document","read_text_file","search_pc_files","search_pc_folders","open_file","open_folder"\]\.includes\(a\.name\)\)/);
 assert.doesNotMatch(summary,/fileActions=actions\.filter\([^;]*text2image/);
 assert.match(summary,/images:\{generated:imageItems\.filter/);
});


test("selected working folder is persisted and becomes the base for relative paths",()=>{
 assert.match(source,/const ACTIVE_ROOT_FILE = path\.join\(DATA_DIR, "active-working-root\.json"\)/);
 assert.match(source,/activeWorkingRoot=real;\s*saveActiveWorkingRoot\(\)/);
 assert.match(source,/activeRoot:real/);
});


test("image generation capability instructions match the active provider",()=>{
 const fn=vm.runInNewContext("("+extractFunction("applyProviderCapabilityContext")+")");
 const transcript=[{role:"system",content:"Base system prompt"}];
 fn(transcript,"openrouter");
 assert.match(transcript[0].content,/text2image.*недоступна/);
 assert.match(transcript[0].content,/переключить провайдера на GigaChat/);
 fn(transcript,"gigachat");
 assert.match(transcript[0].content,/Выбран GigaChat/);
 assert.match(transcript[0].content,/доступна встроенная функция text2image/);
 assert.doesNotMatch(transcript[0].content,/этому провайдеру недоступна/);
});


test("saving a generated image records a copy without incrementing generated-image count",()=>{
 assert.match(source,/name:path\.basename\(toolData\.path\),generated:false,savedToTarget:true/);
 assert.match(source,/images:\{generated:imageItems\.filter\(x=>x\.generated===true\)\.length/);
});


test("Edge launch records process startup and CDP failure diagnostics",()=>{
  const launch=extractFunction("launchDetached");
  assert.match(launch,/process_launch_error/);
  assert.match(launch,/process_spawned/);
  assert.match(launch,/process_exited/);
  const open=extractFunction("openBrowserSite",true);
  assert.match(open,/edge_launch_requested/);
  assert.match(open,/edge_launch_cdp_ready/);
  assert.match(open,/--remote-debugging-port=0/);
  assert.match(open,/debuggingPort: 0/);
  assert.doesNotMatch(open,/9222/);
  assert.match(open,/edge_launch_cdp_failed/);
  assert.match(open,/getEdgeRecoveryContext\(null\)/);
});
test("CDP diagnostics preserve nested native errors such as ECONNREFUSED",()=>{
  const helper=vm.runInNewContext("("+extractFunction("getErrorCauseChain")+")");
  const result=helper({name:"TypeError",message:"fetch failed",cause:{name:"Error",code:"ECONNREFUSED",message:"connect ECONNREFUSED 127.0.0.1:9222"}});
  assert.equal(result.nativeCode,"ECONNREFUSED");
  assert.equal(result.chain.length,2);
  assert.match(source,/wrapped/);
  assert.match(source,/errorChain: causeInfo\.chain/);
});
test("current request scope prevents replaying unrelated historical tasks",()=>{
 assert.match(html,/последняя реплика пользователя в текущем запросе определяет единственное поручение/);
 assert.match(html,/не возобновляй, не повторяй и не выполняй старые поручения/);
 assert.match(html,/Отчёт, список действий, файлы и изображения учитывай только из текущего запроса/);
 assert.match(html,/\.slice\(-12\)/);
 assert.match(html,/x\.dataset\.generatedImageSources&&\/сохранить\|сохрани\|переместить\|скопировать\/i/);
 assert.doesNotMatch(html,/x\.dataset\.functionsStateId\?\{functions_state_id/);
});

test("assistant prompt forbids closing ordinary Edge windows to recover CDP",()=>{
 const ui=fs.readFileSync(path.join(__dirname,"index.html"),"utf8");
 assert.match(ui,/Никогда не советуй закрывать обычные окна Edge/);
 assert.match(ui,/включить remote debugging в текущем экземпляре/);
});
test("assistant prompt forbids invented directory results and distinguishes provider text2image",()=>{
  const ui=fs.readFileSync(path.join(__dirname,"index.html"),"utf8");
  assert.match(ui,/Никогда не выдумывай результаты list_directory/);
  assert.match(ui,/text2image является вызовом провайдера, а не локальным инструментом/);
  assert.match(ui,/Если серверная сводка показывает 0 локальных вызовов/);
});
test("Edge recovery reuses the latest persistent profile to preserve authentication",async()=>{
  const code=extractFunction("resolveEdgeRecoveryProfileDir",true);
  const dirs=[{name:"Recovery-100-aaaaaaaa",mtimeMs:100},{name:"Recovery-200-bbbbbbbb",mtimeMs:200}];
  const fn=vm.runInNewContext("("+code+")",{
    BROWSER_PROFILE_DIR:"C:/Cosmos/EdgeProfile",path,
    fs:{promises:{
      mkdir:async()=>{},
      stat:async target=>{if(target==="C:/Cosmos/EdgeProfile/Recovery")throw Object.assign(new Error("missing"),{code:"ENOENT"});const d=dirs.find(x=>target.endsWith(x.name));if(!d)throw new Error("missing");return {isDirectory:()=>true,mtimeMs:d.mtimeMs};},
      readdir:async()=>dirs.map(d=>({name:d.name,isDirectory:()=>true}))
    }}
  });
  assert.equal(await fn(),"C:/Cosmos/EdgeProfile/Recovery-200-bbbbbbbb");
  assert.match(source,/edge_recovery_profile_selected/);
  const open=extractFunction("openBrowserSite",true);
  assert.match(open,/resolveEdgeRecoveryProfileDir\(\)/);
  assert.match(open,/launchAttempt\(\{ userDataDir: recoveryDir, profileDirectory: null \}, 2, true\)/);
  assert.doesNotMatch(open,/Recovery-.*Date\.now|crypto\.randomBytes/);
  assert.match(open,/ровно одна повторная попытка/i);
  assert.match(open,/--remote-debugging-port=0/);
  const attach=extractFunction("launchCosmosEdgeForAttach",true);
  assert.match(attach,/taskkill\.exe/);
  assert.match(attach,/isOurProfileProcess/);
  assert.match(attach,/activeEdgeUserDataDir = null/);
  assert.match(open,/включать её вручную через edge:\/\/inspect не требуется/i);
});
test("waitForNewBrowserTarget does not disguise a dead CDP connection as navigation timeout",()=>{
  const wait=extractFunction("waitForNewBrowserTarget",true);
  assert.ok(wait.includes("/^EDGE_(?:CONNECTION|DEVTOOLS_ENDPOINT)/"));
  assert.match(wait,/EDGE_NAVIGATION_TIMEOUT/);
});


test("tool retry guard stops after repeated failures even when error codes alternate",()=>{
 const fn=vm.runInNewContext("("+extractFunction("registerToolFailure")+")",{
  String,Number,Map,addDiagnosticLog:()=>{}
 });
 const state={repeatedFailures:new Map(),failuresByTool:new Map(),totalToolFailures:0,lastFailureKey:null,consecutiveFailureCount:0,stopReason:""};
 for(let i=0;i<5;i++)fn(state,"list_directory","ERR_"+i);
 assert.equal(state.totalToolFailures,5);
 assert.equal(state.failuresByTool.get("list_directory"),5);
 assert.match(state.stopReason,/пяти ошибок за один запрос/);
});
test("tool retry guard applies a cumulative eight-failure limit across different tools",()=>{
 const fn=vm.runInNewContext("("+extractFunction("registerToolFailure")+")",{
  String,Number,Map,addDiagnosticLog:()=>{}
 });
 const state={repeatedFailures:new Map(),failuresByTool:new Map(),totalToolFailures:0,lastFailureKey:null,consecutiveFailureCount:0,stopReason:""};
 const sequence=[["tool_a","A1"],["tool_b","B1"],["tool_a","A2"],["tool_b","B2"],["tool_a","A3"],["tool_b","B3"],["tool_a","A4"],["tool_b","B4"]];
 for(const [name,code] of sequence)fn(state,name,code);
 assert.equal(state.totalToolFailures,8);
 assert.match(state.stopReason,/общий предел восьми/);
});
test("tool retry guard still stops three identical consecutive errors",()=>{
 const fn=vm.runInNewContext("("+extractFunction("registerToolFailure")+")",{
  String,Number,Map,addDiagnosticLog:()=>{}
 });
 const state={repeatedFailures:new Map(),failuresByTool:new Map(),totalToolFailures:0,lastFailureKey:null,consecutiveFailureCount:0,stopReason:""};
 fn(state,"open_website","EDGE_NAVIGATION_TIMEOUT");
 fn(state,"open_website","EDGE_NAVIGATION_TIMEOUT");
 fn(state,"open_website","EDGE_NAVIGATION_TIMEOUT");
 assert.match(state.stopReason,/три раза подряд/);
});
test("existing CDP session failure does not launch a duplicate Edge profile",()=>{
 const open=extractFunction("openBrowserSite",true);
 assert.match(open,/duplicateLaunchPrevented:\s*true/);
 assert.match(open,/CDP уже подключён к существующей сессии Edge/);
 assert.match(open,/Повторный запуск другого профиля отменён/);
 assert.match(open,/recovery\.cdpReachable === true && Array\.isArray\(recovery\.tabs\) && recovery\.tabs\.length/);
 assert.match(open,/navigateExistingTarget\(targets,\s*"after_primary_launch_failure"\)/);
 assert.match(open,/edge_recovery_profile_selected/);
});
test("openBrowserSite does not launch a second Edge instance after an existing Puppeteer tab fails navigation",async()=>{
 const code=extractFunction("openBrowserSite",true);
 const target={id:"authenticated-tab",type:"page",url:"https://mail.google.com/",webSocketDebuggerUrl:"puppeteer-managed"};
 const page={goto:async()=>{const error=new Error("Puppeteer navigation timeout");error.code="EDGE_COMMAND_TIMEOUT";throw error;}};
 const fn=vm.runInNewContext("("+code+")",{
  process:{platform:"win32"},
  assertPublicBrowserUrl:async value=>value,
  currentEdgeLaunchConfig:()=>({userDataDir:"C:/Cosmos/EdgeProfile",profileDirectory:"Default"}),
  fs:{promises:{mkdir:async()=>{}}},
  edgeTargets:async()=>[target],
  getPuppeteerPage:()=>page,
  activeBrowserTargetId:null,
  getEdgeRecoveryContext:async id=>({cdpReachable:true,targetId:id,targetStillOpen:true,tabs:[{id:target.id,url:target.url}]}),
  addDiagnosticLog:()=>{}
 });
 await assert.rejects(()=>fn("https://vk.com/feed"),error=>{
  assert.equal(error.code,"EDGE_COMMAND_TIMEOUT");
  assert.equal(error.details.duplicateLaunchPrevented,true);
  return true;
 });
});

test("Downloads is an explicit writable search root and API exposes its path",()=>{
 assert.match(source,/const downloads = path\.join\(os\.homedir\(\), "Downloads"\)/);
 assert.match(source,/fs\.mkdirSync\(downloads, \{ recursive: true \}\)/);
 assert.match(source,/downloadsPath: path\.join\(os\.homedir\(\), "Downloads"\)/);
});
test("generated image pipeline auto-saves each verified image to Downloads as JPG",()=>{
 assert.match(source,/generated_image_autosaved/);
 assert.match(source,/generated_image_auto_save_failed/);
 assert.match(source,/autoExtension=requestedFormat==="png"\?"\.png":"\.jpg"/);
 assert.match(source,/saveGeneratedImage\(name,autoTarget,true\)/);
 assert.match(source,/savedToTarget:!!autoSave/);
});
test("final image generation path uses the same explicit JPG/PNG policy",()=>{
 assert.match(source,/saveGeneratedImagesFromText\(finalMessage\.content \|\| "", finalData\.__cosmosProviderMeta \|\| \{\}, requestedImageOutputFormat\(state\.transcript\)\)/);
 assert.match(source,/finalSavedImagePaths/);
});

test("image output format defaults to JPG and switches to PNG only on explicit request",()=>{
 const fn=vm.runInNewContext("("+extractFunction("requestedImageOutputFormat")+")",{String});
 assert.equal(fn("Сгенерируй космический пляж"),"jpg");
 assert.equal(fn("Сохрани изображение в формате PNG"),"png");
 assert.equal(fn("Нужен файл .png"),"png");
 assert.equal(fn("Сделай картинку в PNG"),"png");
 assert.equal(fn("Не PNG, а JPG"),"jpg");
 assert.equal(fn("Не делай PNG, сделай JPG"),"jpg");
});

test("image output defaults to JPEG and converts only when PNG is explicitly requested",()=>{
 assert.ok(source.includes('requestedExtension===".png"?"png":"jpg"'));
 assert.match(source,/convertImageFormat\(real,target,outputFormat\)/);
 assert.match(source,/outputFormat==="jpg"&&!jpg/);
 assert.match(source,/outputFormat==="png"&&!png/);
});
test("Quick Access exposes a dedicated Downloads folder button",()=>{
 assert.match(html,/id="openDownloads"/);
 assert.match(html,/Открыть «Загрузки»/);
 assert.match(html,/Изображения сохраняются сюда автоматически в JPG/);
 assert.match(html,/\/api\/drives/);
});
test("agent prompt does not ask for filename before automatic image save",()=>{
 assert.match(html,/автоматически сохраняет копию в пользовательскую папку Downloads/);
 assert.match(html,/Не спрашивай имя файла для автоматической копии/);
 assert.match(html,/PNG создавай только если пользователь явно попросил PNG/);
});

test("automatic image-edit detection requires a visual edit intent and ignores ordinary messages",()=>{
 const match=html.match(/function isImageEditRequest\(prompt\)\s*\{[\s\S]*?\n\}/);
 assert.ok(match,"image edit intent helper exists");
 const fn=vm.runInNewContext("("+match[0]+")");
 assert.equal(fn("Сделай новый документ"),false);
 assert.equal(fn("Добавь строку в таблицу"),false);
 assert.equal(fn("Что ты изменил в коде?"),false);
 assert.equal(fn("Что там с лежаком?"),false);
 assert.equal(fn("Расскажи, как выбрать фон для сайта"),false);
 assert.equal(fn("Измени фон на этой фотографии"),true);
 assert.equal(fn("Сделай поуютнее и лежак пусть смотрит в море"),true);
 assert.equal(fn("Поверни шезлонг к океану"),true);
});
test("automatically recovered image stays local to the current request and cannot leak into later messages",()=>{
 assert.match(html,/const requestAttachments=attachedFiles\.slice\(\)/);
 assert.match(html,/requestAttachments\.push\(image\)/);
 assert.doesNotMatch(html,/attachedFiles\.push\(image\)/);
 assert.match(html,/api\("\/api\/assistant\/vision"[\s\S]*?attachments:requestAttachments\.map/);
 assert.match(html,/if\(requestAttachments\.length&&!autoAttachedName\)/);
});

test("natural image-edit requests with an existing chat image route to image editing",()=>{
 assert.match(html,/function isImageEditRequest/);
 assert.match(html,/loadLastGeneratedImageForEdit/);
 assert.match(html,/generatedImageSources/);
 assert.match(html,/Перегенерацию вместо редактирования я не запускаю/);
 assert.match(source,/поуютнее\|уютнее\|красивее\|лежак\|шезлонг/);
 assert.match(source,/api\.openai\.com\/v1\/images\/edits/);
});
test("journal token totals remain numeric when sensitive diagnostic fields are masked",()=>{
 const match=html.match(/function summarizeJournalUsage\(entries\)\s*\{[\s\S]*?\n\}/);
 assert.ok(match,"journal usage summary helper exists");
 const fn=vm.runInNewContext("("+match[0]+")");
 const result=fn([
  {type:"model_final_usage",promptTokens:"[скрыто]",completionTokens:"[скрыто]",totalTokens:"[скрыто]",usage:{prompt_tokens:120,completion_tokens:30,total_tokens:150}},
  {type:"model_usage",promptTokens:10,completionTokens:5,totalTokens:15},
  {type:"diagnostic",promptTokens:999,completionTokens:999,totalTokens:1998}
 ]);
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{prompt:130,completion:35,total:165});
 assert.equal(typeof result.prompt,"number");
 assert.equal(typeof result.completion,"number");
 assert.equal(typeof result.total,"number");
});

test("GigaChat image-edit requests without a separate OpenAI key fail with an explicit instruction",()=>{
 const start=source.indexOf('if (req.method === "POST" && url.pathname === "/api/assistant/vision")');
 assert.notEqual(start,-1);
 const route=source.slice(start,start+5200);
 assert.match(route,/if \(editIntent && imageOnly\)/);
 assert.match(route,/if \(!imageEditApiKey\) return send\(res, 400/);
 assert.match(route,/отдельный OpenAI API key/);
 assert.match(route,/Анализ и сравнение фото по-прежнему выполняются через GigaChat/);
 assert.match(route,/api\.openai\.com\/v1\/images\/edits/);
});

test("control_browser_media succeeds only with verified playback or pause state",async()=>{
 const fn=vm.runInNewContext("("+extractFunction("controlBrowserMedia",true)+")",{
  activeSiteTarget:async()=>({id:"vk-tab",url:"https://vk.com/music"}),
  edgeEvaluate:async(_target,expression)=>vm.runInNewContext(expression,{
   document:{querySelectorAll:selector=>selector==="audio,video"?[media]:[]},
   getComputedStyle:()=>({visibility:"visible",display:"block"}),
   setTimeout,Promise,URL,Number,String,media
  })
 });
 const media={
  paused:true,ended:false,readyState:4,currentTime:0,duration:180,
  currentSrc:"https://cdn.example.test/song.mp3",src:"",play:async function(){this.paused=false;this.currentTime=1;},
  pause:function(){this.paused=true;}
 };
 const play=await fn("current","play");
 assert.equal(play.ok,true);
 assert.equal(play.verified,true);
 assert.equal(play.paused,false);
 const pause=await fn("current","pause");
 assert.equal(pause.ok,true);
 assert.equal(pause.verified,true);
 assert.equal(pause.paused,true);
});

test("image edit provider failures preserve stage, HTTP status, request ID and error code",()=>{
 assert.match(source,/image_edit_request_started/);
 assert.match(source,/stage:"request"/);
 assert.match(source,/stage:"provider_result"/);
 assert.match(source,/requestId/);
 assert.match(source,/errorCode:data\.error\?\.code/);
});

test("image edit endpoint also auto-saves to Downloads as JPEG",()=>{assert.match(source,/provider:"openai"\}\);/);assert.match(source,/generated_image_autosaved/);assert.match(source,/image_edited.*savedToTarget/);});
test("text2image response reports actual automatic Downloads paths",()=>{assert.match(source,/Автоматически сохранено в «Загрузки»/);assert.match(source,/savedImagePaths/);});

test("save_generated_image contract separates sourceName from destination filename",()=>{
 assert.match(source,/sourceName — только latest/);
 assert.match(source,/не имя назначения/);
 assert.match(html,/sourceName — это ИСТОЧНИК, а не имя назначения/);
 assert.match(html,/никогда не передавай туда имя вроде/);
 assert.match(html,/имя файла и папка указываются только в targetPath/);
});

test("latest generated image selection is limited to verified images from the current Bridge session",()=>{
 assert.match(source,/let latestGeneratedImageNames = \[\]/);
 assert.match(source,/latestGeneratedImageNames = \[\]/);
 assert.match(source,/latestGeneratedImageNames\.push\(name\)/);
 assert.match(source,/latestGeneratedImageNames\.slice\(\)\.reverse\(\)/);
 assert.match(source,/Нет изображения, сгенерированного и проверенного в текущем сеансе Bridge/);
 assert.match(source,/saveGeneratedImagesFromText\(message\.content \|\| "", data\.__cosmosProviderMeta \|\| \{\}, requestedImageOutputFormat\(state\.transcript\)\)/);
});

test("GigaChat transcript converts tool calls to native function messages with object arguments",()=>{
 const argumentNormalizer=vm.runInNewContext("(" + extractFunction("normalizeGigaChatFunctionArguments") + ")",{JSON});
 const fn=vm.runInNewContext("(" + extractFunction("normalizeGigaChatTranscript") + ")",{Array,Map,String,JSON,normalizeGigaChatFunctionArguments:argumentNormalizer});
 const result=fn([
  {role:"system",content:"rules",functions:[{name:"bad"}]},
  {role:"assistant",content:"",tool_calls:[{id:"call-1",type:"function",function:{name:"open_website",arguments:"{\"url\":\"https://vk.ru\"}"}}]},
  {role:"tool",tool_call_id:"call-1",content:"{\"ok\":false,\"error\":\"navigation timeout\"}",thinking_functions:["bad"]},
  {role:"user",content:"continue",tool_call_id:"invalid"}
 ]);
 assert.deepEqual(JSON.parse(JSON.stringify(result)),[
  {role:"system",content:"rules"},
  {role:"assistant",content:"",function_call:{name:"open_website",arguments:{url:"https://vk.ru"}}},
  {role:"function",name:"open_website",content:"{\"ok\":false,\"error\":\"navigation timeout\"}"},
  {role:"user",content:"continue"}
 ]);
 assert.ok(result.every(message=>["system","user","assistant","function"].includes(message.role)));
 assert.ok(result.every(message=>!Object.hasOwn(message,"tool_calls")&&!Object.hasOwn(message,"tool_call_id")&&!Object.hasOwn(message,"functions")&&!Object.hasOwn(message,"thinking_functions")));
});
test("GigaChat transcript rejects malformed function arguments before sending a provider request",()=>{
 const argumentNormalizer=vm.runInNewContext("(" + extractFunction("normalizeGigaChatFunctionArguments") + ")",{JSON});
 const fn=vm.runInNewContext("(" + extractFunction("normalizeGigaChatTranscript") + ")",{Array,Map,String,JSON,normalizeGigaChatFunctionArguments:argumentNormalizer});
 assert.throws(()=>fn([{role:"assistant",function_call:{name:"open_website",arguments:"{bad json"}}]),/некорректные JSON-аргументы/);
});


test("GigaChat functions_state_id is excluded from messages and extracted for the request envelope",()=>{
 const argumentNormalizer=vm.runInNewContext("(" + extractFunction("normalizeGigaChatFunctionArguments") + ")",{JSON});
 const normalize=vm.runInNewContext("(" + extractFunction("normalizeGigaChatTranscript") + ")",{Array,Map,String,JSON,normalizeGigaChatFunctionArguments:argumentNormalizer});
 const extract=vm.runInNewContext("(" + extractFunction("extractGigaChatFunctionsStateId") + ")",{Array,String});
 const input=[
  {role:"assistant",content:"",functions_state_id:"fs-state-old",tool_calls:[
   {id:"call-a",type:"function",function:{name:"open_website",arguments:"{\"url\":\"https://vk.ru\"}"}},
   {id:"call-b",type:"function",function:{name:"read_page",arguments:"{}"}}
  ]},
  {role:"tool",tool_call_id:"call-a",content:"{\"ok\":true}"},
  {role:"tool",tool_call_id:"call-b",content:"{\"ok\":true}"},
  {role:"assistant",content:"continued",functions_state_id:"fs-state-current"}
 ];
 const result=normalize(input);
 assert.equal(extract(input),"fs-state-current");
 assert.ok(result.every(message=>!Object.hasOwn(message,"functions_state_id")));
 assert.equal(result[0].function_call.name,"open_website");
 assert.equal(result[1].function_call.name,"read_page");
 assert.equal(result[2].role,"function");
 assert.equal(result[3].role,"function");
});
test("GigaChat request diagnostics contain structural metadata but never prompt or API key content",()=>{
 const fn=vm.runInNewContext("(" + extractFunction("summarizeProviderRequest") + ")",{
  Buffer,crypto:require("node:crypto"),Object,Array,String
 });
 const payload={model:"GigaChat-3-Ultra",messages:[
  {role:"system",content:"private prompt"},
  {role:"assistant",content:"",function_call:{name:"open_website",arguments:{url:"https://vk.ru"}}},
  {role:"function",name:"open_website",content:"private tool result"}
 ],functions:[{name:"open_website"}],functions_state_id:"opaque-id"};
 const body=JSON.stringify(payload);
 const diagnostic=fn(payload,body);
 assert.equal(diagnostic.messageCount,3);
 assert.equal(diagnostic.functionsStateIdPresent,true);
 assert.deepEqual(JSON.parse(JSON.stringify(diagnostic.functionsStateIdMessageIndexes)),[]);
 assert.deepEqual(JSON.parse(JSON.stringify(diagnostic.functionCallNames)),["open_website"]);
 assert.equal(JSON.stringify(diagnostic).includes("private prompt"),false);
 assert.equal(JSON.stringify(diagnostic).includes("opaque-id"),false);
 assert.equal(diagnostic.requestBytes,Buffer.byteLength(body,"utf8"));
 assert.equal(diagnostic.requestSha256.length,64);
});

test("browser driver uses Puppeteer for Edge attachment, page navigation and evaluation",()=>{
 const targets=extractFunction("edgeTargets",true);
 const evaluate=extractFunction("edgeEvaluate",true);
 const command=extractFunction("edgeCommand",true);
 const wait=extractFunction("waitForBrowserNavigation",true);
 assert.match(targets,/getPuppeteerContext/);
 assert.doesNotMatch(targets,/fetch\(["']http:\/\/127\.0\.0\.1:9222\/json\/list/);
 assert.match(evaluate,/page\.evaluate/);
 assert.doesNotMatch(evaluate,/new WebSocket/);
 assert.match(command,/page\.createCDPSession\(\)/);
 assert.doesNotMatch(command,/new WebSocket/);
 assert.match(wait,/page\.waitForFunction\(\(\) => document\.readyState/);
 assert.match(source,/async function connectToExistingEdgeProfile/);
 assert.match(source,/browserWSEndpoint: endpoint\.wsEndpoint/);
 assert.match(source,/page\.goto\(targetUrl, \{ waitUntil: "domcontentloaded"/);
 assert.match(source,/context\.newPage\(\)/);
 assert.match(source,/bringToFront\(\)/);
});

test("Edge CDP attach keeps Cosmos mode isolated from the personal Edge profile",()=>{
 const block=extractFunction("getPuppeteerContext",true);
 assert.match(block,/activeEdgeUserDataDir/);
 assert.match(block,/launchConfig\.userDataDir/);
 assert.match(block,/browserProfileSelection\.mode === "cosmos"/);
 assert.ok(block.includes("connectToExistingEdgeProfile(puppeteer, userDataDir, candidate.source)"));
 assert.doesNotMatch(block,/existing-user-edge-fallback/);
 assert.doesNotMatch(block,/EDGE_USER_DATA_DIR, source:/);
 assert.match(block,/wrapped\.code = cause && cause\.code \|\| "EDGE_CONNECTION_FAILED"/);
 assert.doesNotMatch(block,/wrapped\.code = "EDGE_CONNECTION_TIMEOUT"/);
});
test("Edge CDP attach ignores stale DevToolsActivePort files when the port is not listening",()=>{
 const block=extractFunction("getPuppeteerContext",true);
 const attach=extractFunction("connectToExistingEdgeProfile",true);
 assert.ok(block.includes("connectToExistingEdgeProfile(puppeteer, userDataDir, candidate.source)"));
 assert.ok(attach.includes("isListening(endpoint.port)"));
 assert.match(block,/EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE/);
 assert.match(attach,/staleEndpointIgnored:\s*true/);
 assert.match(attach,/edge_cdp_not_listening/);
 assert.match(block,/не будет закрывать окна/);
});
test("ECONNREFUSED is not retried as a transient Edge target failure",()=>{
 const block=extractFunction("isRetryableEdgeTargetsError");
 assert.match(block,/code === "ECONNREFUSED"/);
 assert.match(block,/EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE/);
});
test("Edge user-profile failure never instructs the user to close normal Edge windows",()=>{
 assert.doesNotMatch(source,/Закрой все окна Edge/);
 assert.doesNotMatch(source,/закрой Edge обычным способом/);
 assert.match(source,/Bridge не будет закрывать обычные окна Edge/);
});
test("Edge target enumeration preserves the original CDP error code after retries",()=>{
 const block=source.slice(source.indexOf("async function edgeTargets"),source.indexOf("async function waitForPageNetworkQuiet"));
 assert.match(block,/if \(!error\.code\) error\.code = "EDGE_CONNECTION_FAILED"/);
 assert.doesNotMatch(block,/error\.code = "EDGE_CONNECTION_TIMEOUT"/);
});


test("CDP retry guard counts the same CDP error across different tools",()=>{
 const fn=vm.runInNewContext("("+extractFunction("registerToolFailure")+")",{
  String,Number,Map,addDiagnosticLog:()=>{}
 });
 const state={repeatedFailures:new Map(),failuresByTool:new Map(),failuresByCode:new Map(),totalToolFailures:0,lastFailureKey:null,consecutiveFailureCount:0,stopReason:""};
 fn(state,"list_browser_tabs","EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE");
 fn(state,"open_website","EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE");
 const result=fn(state,"read_browser_page","EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE");
 assert.equal(state.failuresByCode.get("EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE"),3);
 assert.equal(result.codeFailureCount,3);
 assert.match(state.stopReason,/CDP недоступен/);
 assert.match(state.stopReason,/select_edge_profile/);
});

test("CDP recovery protocol is appended once and preserves provider context",()=>{
 const normalize=vm.runInNewContext("("+extractFunction("normalizeTranscript")+")",{Array,String});
 const apply=vm.runInNewContext("("+extractFunction("applyProviderCapabilityContext")+")",{String});
 const first=normalize([{role:"system",content:"Base instructions"}]);
 const enriched=apply(first,"gigachat");
 const second=normalize(enriched);
 const content=second[0].content;
 assert.equal((content.match(/ПРОТОКОЛ CDP\/EDGE — ОБЯЗАТЕЛЕН:/g)||[]).length,1);
 assert.match(content,/EDGE_DEVTOOLS_ENDPOINT_UNAVAILABLE/);
 assert.match(content,/select_edge_profile с аргументом/);
 assert.match(content,/Не советуй edge:\/\/flags/);
 assert.match(content,/не переключайся молча в Cosmos/);
 assert.match(content,/ТЕКУЩИЙ ПРОВАЙДЕР BRIDGE/);
 assert.match(content,/сначала open_website и дождись успешного результата навигации/);
 assert.match(content,/Не читай вкладку до открытия/);
 assert.match(content,/text2image/);
});

test("open_application blocks Edge launches and command-line flags",()=>{
 const start=source.indexOf('if (name === "open_application")');
 const end=source.indexOf('if (name === "list_edge_profiles")',start);
 const block=source.slice(start,end);
 assert.match(block,/EDGE_LAUNCH_FLAGS_NOT_SUPPORTED/);
 assert.match(block,/app === "edge"/);
 assert.match(block,/EDGE_MANAGED_LAUNCH_REQUIRED/);
 assert.match(source,/ручные флаги запуска не поддерживаются/);
});

test("select_edge_profile accepts explicit Cosmos mode without a personal directory",()=>{
 assert.match(source,/mode: \{ type: "string", enum: \["cosmos", "user"\] \}/);
 assert.match(source,/args\.mode === "cosmos" \|\| args\.directory === "cosmos"/);
 assert.match(source,/setEdgeProfile\("cosmos"\)/);
});


test("switching Edge profile drops stale CDP state without closing the browser",()=>{
 const block=extractFunction("setEdgeProfile",true);
 assert.match(block,/puppeteerBrowser\.disconnect\(\)/);
 assert.match(block,/puppeteerBrowser = null/);
 assert.match(block,/activeEdgeUserDataDir = null/);
 assert.match(block,/puppeteerSessions = new WeakMap\(\)/);
 assert.doesNotMatch(block,/\.close\(\)/);
});


test("CDP errors expose a machine-readable Cosmos recovery action",()=>{
 const endpoint=extractFunction("readEdgeDevToolsEndpoint",true);
 const attach=extractFunction("connectToExistingEdgeProfile",true);
 const open=extractFunction("openBrowserSite",true);
 assert.match(endpoint,/recoveryAction: \{ tool: "select_edge_profile", args: \{ mode: "cosmos" \} \}/);
 assert.match(attach,/recoveryAction: \{ tool: "select_edge_profile", args: \{ mode: "cosmos" \} \}/);
 assert.match(open,/recoveryAction: \{ tool: "select_edge_profile", args: \{ mode: "cosmos" \} \}/);
 assert.doesNotMatch(endpoint,/включи Remote debugging в edge:\/\/inspect/);
});


test("browser DOM reader falls back from innerText to textContent and accepts short text",()=>{
 const fn=vm.runInNewContext("("+extractFunction("browserPageReadInPage")+")",{
  document:{
   body:{innerText:"",textContent:" OK "},
   documentElement:{innerText:" OK ",textContent:" OK "},
   title:"Short page",readyState:"complete",
   querySelectorAll:()=>[]
  },
  location:{href:"https://example.org/"},Array,String
 });
 const result=fn();
 assert.equal(result.text,"OK");
 assert.equal(result.title,"Short page");
 assert.equal(result.bodyExists,true);
 assert.equal(result.bodyTextLength,0);
 assert.equal(result.bodyTextContentLength,4);
});

test("empty browser DOM read preserves target title and URL plus evaluate diagnostics",async()=>{
 const code=extractFunction("readActiveBrowserPage",true);
 const target={id:"tab-1",type:"page",title:"Example Domain",url:"https://example.org/"};
 const diagnostics=page=>({title:String(page&&page.title||""),url:String(page&&page.url||""),readyState:String(page&&page.readyState||""),bodyExists:page&&page.bodyExists===true,bodyTextLength:Number(page&&page.bodyTextLength||0),bodyTextContentLength:Number(page&&page.bodyTextContentLength||0),htmlTextLength:Number(page&&page.htmlTextLength||0),textLength:String(page&&page.text||"").trim().length});
 const logs=[];
 let clock=1000;
 const fakeDate={now:()=>{const current=clock;clock+=6000;return current;}};
 const fn=vm.runInNewContext("("+code+")",{
  activeSiteTarget:async()=>target,
  browserPageReadInPage:()=>({}),
  edgeEvaluate:async()=>({}),
  browserPageReadDiagnostics:diagnostics,
  addDiagnosticLog:(name,data)=>logs.push({name,data}),
  Date:fakeDate,Promise,setTimeout
 });
 await assert.rejects(fn("current"),error=>{
  assert.equal(error.code,"BROWSER_PAGE_TEXT_EMPTY");
  assert.equal(error.details.title,"Example Domain");
  assert.equal(error.details.url,"https://example.org/");
  assert.deepEqual(JSON.parse(JSON.stringify(error.details.evaluateReturnType)),{type:"object",keys:[]});
  assert.equal(error.details.evaluateError,null);
  assert.equal(error.details.attempt,1);
  return true;
 });
 assert.equal(logs[0].name,"browser_page_read_empty");
 assert.equal(logs[0].data.targetType,"page");
});
test("browser DOM evaluate exceptions are retained in diagnostics without blind retries",async()=>{
 const code=extractFunction("readActiveBrowserPage",true);
 const target={id:"tab-2",type:"page",title:"Example Domain",url:"https://example.org/"};
 const logs=[];
 const fn=vm.runInNewContext("("+code+")",{
  activeSiteTarget:async()=>target,
  browserPageReadInPage:()=>({}),
  edgeEvaluate:async()=>{throw Object.assign(new Error("execution context was destroyed"),{code:"INTERNAL_ERROR"});},
  browserPageReadDiagnostics:()=>({title:"",url:"",readyState:"",bodyExists:false,bodyTextLength:0,bodyTextContentLength:0,htmlTextLength:0,textLength:0}),
  addDiagnosticLog:(name,data)=>logs.push({name,data}),
  Date,Promise,setTimeout
 });
 await assert.rejects(fn("current"),error=>{
  assert.equal(error.details.evaluateError.message,"execution context was destroyed");
  assert.equal(error.details.title,"Example Domain");
  assert.equal(error.details.url,"https://example.org/");
  assert.equal(error.details.attempt,1);
  return true;
 });
 assert.equal(logs[0].data.evaluateError.code,"INTERNAL_ERROR");
});
test("selecting the already active Cosmos profile is a no-op and preserves the CDP session",async()=>{
 const code=extractFunction("setEdgeProfile",true);
 let targetCalls=0,disconnectCalls=0,writeCalls=0;
 const selection={mode:"cosmos",directory:null};
 const fn=vm.runInNewContext("("+code+")",{
  String,browserProfileSelection:selection,
  edgeTargets:async()=>{targetCalls++;return [{id:"tab-1"}];},
  addDiagnosticLog:()=>{},
  fs:{writeFileSync:()=>{writeCalls++;}},
  EDGE_PROFILE_CONFIG_FILE:"profile.json",
  puppeteerBrowser:{disconnect:()=>{disconnectCalls++;}},
  puppeteerContext:{},puppeteerConnectPromise:null,activeEdgeUserDataDir:"profile",
  activeBrowserTargetId:"tab-1",puppeteerPageById:new Map([["tab-1",{}]]),
  puppeteerSessions:new WeakMap()
 });
 const result=await fn("cosmos");
 assert.equal(result.success,true);
 assert.equal(result.unchanged,true);
 assert.equal(result.message,"Cosmos-профиль уже активен. Существующие вкладки и соединение сохранены.");
 assert.equal(targetCalls,0);
 assert.equal(disconnectCalls,0);
 assert.equal(writeCalls,0);
});
test("browser page read exposes bounded diagnostics instead of requiring 30 characters",()=>{
 const read=extractFunction("readActiveBrowserPage",true);
 assert.ok(read.includes("browserPageReadInPage.toString()"));
 assert.match(read,/BROWSER_PAGE_TEXT_EMPTY/);
 assert.match(read,/browser_page_read_empty/);
 assert.ok(read.includes("deadline=startedAt+5000"));
 assert.doesNotMatch(read,/length>30|length<=30|10 секунд/);
});

test("wait_browser_page polls DOM directly and does not recursively call read_browser_page",()=>{
 const wait=extractFunction("waitBrowserPage",true);
 assert.ok(wait.includes("browserPageReadInPage.toString()"));
 assert.match(wait,/pageReady:false/);
 assert.match(wait,/browser_page_wait_empty/);
 assert.ok(!wait.includes("readActiveBrowserPage("));
});

test("terminal DNS failures stop immediately and repeated empty-page reads stop after one wait",()=>{
 const fn=vm.runInNewContext("("+extractFunction("registerToolFailure")+")",{
  String,Number,Map,addDiagnosticLog:()=>{}
 });
 const state=()=>({repeatedFailures:new Map(),failuresByTool:new Map(),failuresByCode:new Map(),totalToolFailures:0,lastFailureKey:null,consecutiveFailureCount:0,stopReason:""});
 const dns=state();
 fn(dns,"open_website","DNS_RESOLUTION_FAILED");
 assert.match(dns.stopReason,/терминальной ошибкой/);
 const page=state();
 fn(page,"read_browser_page","BROWSER_PAGE_TEXT_EMPTY");
 assert.equal(page.stopReason,"");
 fn(page,"wait_browser_page","OK");
 const result=fn(page,"read_browser_page","BROWSER_PAGE_TEXT_EMPTY");
 assert.equal(result.sameFailureCount,2);
 assert.match(page.stopReason,/повторное чтение/);
});

test("Edge protocol limits empty page recovery to one wait attempt",()=>{
 const normalize=vm.runInNewContext("("+extractFunction("normalizeTranscript")+")",{Array,String});
 const result=normalize([{role:"system",content:"Base instructions"}]);
 assert.match(result[0].content,/BROWSER_PAGE_TEXT_EMPTY/);
 assert.match(result[0].content,/один вызов wait_browser_page/);
 assert.match(result[0].content,/pageReady=false/);
});


test("edgeEvaluate executes the guarded source expression and invokes bare function expressions",async()=>{
  const code=extractFunction("edgeEvaluate",true);
  const seen=[];
  const page={evaluate:async expression=>{
   seen.push(expression);
   return await new Function("return ("+expression+")")();
  },url:()=>"https://example.org/"};
  const fn=vm.runInNewContext("("+code+")",{
   getPuppeteerPage:()=>page,Promise,setTimeout,clearTimeout,Object,Array,String,Error,addDiagnosticLog:()=>{}
  });
  const result=await fn({id:"tab-real-evaluate"},"(()=>({text:'Example Domain',url:'https://example.org/'}))()");
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{text:"Example Domain",url:"https://example.org/"});
  assert.equal(seen.length,1);
  assert.match(seen[0],/^\(async\(\)=>/);
  const bare=await fn({id:"tab-bare-function"},"() => ({text:'invoked bare function'})");
  assert.deepEqual(JSON.parse(JSON.stringify(bare)),{text:"invoked bare function"});
 });
test("edgeEvaluate unwraps only a valid Cosmos success envelope",async()=>{
 const code=extractFunction("edgeEvaluate",true);
 const page={evaluate:async()=>({__cosmosEvalOk:true,value:{text:"Example Domain",url:"https://example.org/"}}),url:()=>"https://example.org/"};
 const fn=vm.runInNewContext("("+code+")",{getPuppeteerPage:()=>page,Promise,setTimeout,clearTimeout,Object,Array,String,Error,addDiagnosticLog:()=>{}});
 const result=await fn({id:"tab-success"},"({text:'Example Domain'})");
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{text:"Example Domain",url:"https://example.org/"});
});
test("edgeEvaluate keeps guarded expression failures distinct from unexpected envelopes",async()=>{
 const code=extractFunction("edgeEvaluate",true);
 const page={evaluate:async()=>({__cosmosEvalOk:false,name:"TypeError",message:"bad expression",stack:"stack"}),url:()=>"https://example.org/"};
 const fn=vm.runInNewContext("("+code+")",{getPuppeteerPage:()=>page,Promise,setTimeout,clearTimeout,Object,Array,String,Error,addDiagnosticLog:()=>{}});
 await assert.rejects(fn({id:"tab-failure"},"throw new Error('bad')"),error=>{
  assert.equal(error.code,"INTERNAL_ERROR");
  assert.equal(error.details.name,"TypeError");
  assert.equal(error.details.message,"bad expression");
  return true;
 });
});
test("edgeEvaluate rejects page-like objects without the Cosmos envelope marker",async()=>{
 const code=extractFunction("edgeEvaluate",true);
 const page={evaluate:async()=>({url:"https://example.org/",title:"Example Domain"}),url:()=>"https://example.org/"};
 const logs=[];
 const fn=vm.runInNewContext("("+code+")",{getPuppeteerPage:()=>page,Promise,setTimeout,clearTimeout,Object,Array,String,Error,addDiagnosticLog:(name,data)=>logs.push({name,data})});
 await assert.rejects(fn({id:"tab-unexpected"},"({title:'Example Domain'})"),error=>{
  assert.equal(error.code,"EDGE_EVALUATE_UNEXPECTED_FORMAT");
  assert.deepEqual(JSON.parse(JSON.stringify(error.details.actualKeys)),["url","title"]);
  assert.equal(error.details.hasCosmosEvalOk,false);
  assert.equal(error.details.url,"https://example.org/");
  return true;
 });
 assert.equal(logs[0].name,"edge_evaluate_unexpected_format");
});
test("empty browser page error includes the actual target title and URL",async()=>{
 const code=extractFunction("readActiveBrowserPage",true);
 const target={id:"tab-message",type:"page",title:"Example Domain",url:"https://example.org/"};
 const diagnostics=page=>({title:"",url:"",readyState:"complete",bodyExists:true,bodyTextLength:0,bodyTextContentLength:0,htmlTextLength:0,textLength:0});
 const fn=vm.runInNewContext("("+code+")",{
  activeSiteTarget:async()=>target,browserPageReadInPage:()=>({}),edgeEvaluate:async()=>({title:"",url:"",text:""}),
  browserPageReadDiagnostics:diagnostics,addDiagnosticLog:()=>{},Date:{now:(()=>{let clock=1000;return()=>{const current=clock;clock+=6000;return current;};})()},
  Promise,setTimeout
 });
 await assert.rejects(fn("current"),error=>{
  assert.equal(error.code,"BROWSER_PAGE_TEXT_EMPTY");
  assert.match(error.message,/Заголовок: Example Domain/);
  assert.match(error.message,/URL: https:\/\/example\.org\//);
  return true;
 });
});

test("edgeEvaluate preserves the dedicated timeout error and recovery diagnostics",async()=>{
 const code=extractFunction("edgeEvaluate",true);
 const page={evaluate:()=>new Promise(()=>{}),url:()=>"https://example.org/"};
 const fn=vm.runInNewContext("("+code+")",{
  getPuppeteerPage:()=>page,getEdgeRecoveryContext:async()=>({mode:"cosmos"}),
  Promise,setTimeout:(callback,ms)=>{assert.equal(ms,20000);Promise.resolve().then(callback);return 77;},
  clearTimeout:()=>{},Object,Array,String,Error,addDiagnosticLog:()=>{}
 });
 await assert.rejects(fn({id:"tab-timeout"},"new Promise(()=>{})"),error=>{
  assert.equal(error.code,"EDGE_EVALUATE_TIMEOUT");
  assert.equal(error.details.timeoutMs,20000);
  assert.equal(error.details.mayHaveCompleted,true);
  assert.deepEqual(JSON.parse(JSON.stringify(error.details.recovery)),{mode:"cosmos"});
  return true;
 });
});
