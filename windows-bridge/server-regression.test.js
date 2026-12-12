"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"server.js"),"utf8");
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
test("DNS resolver calls the system resolver instead of recursing",async()=>{
  const code=extractFunction("resolvePublicAddresses",true);
  let calls=0;
  const dns={
    lookup:async(host,options)=>{calls++;assert.equal(host,"example.com");assert.equal(options.all,true);return [{address:"93.184.216.34",family:4}]},
    resolve4:async()=>[],resolve6:async()=>[]
  };
  const fn=vm.runInNewContext("("+code+")",{dns,Promise,setTimeout});
  const result=await fn("example.com");
  assert.equal(calls,1);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),[{address:"93.184.216.34",family:4}]);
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
test("browser navigation waits for DOM readiness",()=>{
  assert.match(source,/async function waitForBrowserNavigation/);
  assert.ok(source.includes("document.addEventListener('DOMContentLoaded'"));
  assert.match(source,/EDGE_NAVIGATION_TIMEOUT/);
});
test("both browser click paths report click blockers instead of clicking through overlays",()=>{
  assert.match(source,/async function clickBrowserRef/);
  assert.match(source,/async function clickBrowserElement/);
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
  assert.ok(source.includes("state.consecutiveFailureCount >= 3"));
});
test("working folders include Desktop Ai and validate saved output",()=>{
  assert.ok(source.includes("    desktop,"));
  assert.ok(source.includes("fs.promises.realpath(parent)"));
  assert.ok(source.includes("verification?.verified!==true"));
  assert.ok(source.includes("Number(result.sheets)!==normalized.length"));
});
test("expired and missing browser refs trigger a fresh snapshot",()=>{
  assert.ok(source.includes('["SNAPSHOT_EXPIRED","SNAPSHOT_STALE","REF_NOT_FOUND","STALE_REF","CLICK_BLOCKED"]'));
  assert.ok(source.includes("refreshedSnapshot"));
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
  const record=vm.runInNewContext("("+extractFunction("recordConfirmedAction")+")",{Map});
  const state={actions:[],repeatedFailures:new Map(),consecutiveFailureCount:0,lastFailureKey:null,stopReason:""};
  record(state,"click_browser_element",{ok:true,data:{message:"Clicked and verified"}});
  assert.equal(state.actions[0].ok,true);
  assert.equal(state.actions[0].summary,"Clicked and verified");
  const failed={actions:[],repeatedFailures:new Map(),consecutiveFailureCount:0,lastFailureKey:null,stopReason:""};
  for(let i=0;i<3;i++)record(failed,"run_powershell",{ok:false,error:"PowerShell failed",code:"POWERSHELL_EXIT_1"});
  assert.equal(failed.consecutiveFailureCount,3);
  assert.match(failed.stopReason,/три раза подряд/);
});

test("Edge timeout recovery inspects open tabs without replaying the command",async()=>{
  const code=extractFunction("getEdgeRecoveryContext",true);
  const fn=vm.runInNewContext("("+code+")",{
    URL,AbortSignal:{timeout:ms=>({timeout:ms})},activeBrowserTargetId:"tab-1"
  });
  const result=await fn("tab-1",async(url,options)=>{
    assert.equal(url,"http://127.0.0.1:9222/json/list");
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
  assert.match(source,/mayHaveCompleted:true,recovery:await getEdgeRecoveryContext\(target\.id\)/);
});
test("Edge timeout recovery reports an unavailable CDP endpoint safely",async()=>{
  const code=extractFunction("getEdgeRecoveryContext",true);
  const fn=vm.runInNewContext("("+code+")",{
    URL,AbortSignal:{timeout:()=>({})},activeBrowserTargetId:null
  });
  const result=await fn("missing",async()=>{throw new Error("connection refused")});
  assert.equal(result.cdpReachable,false);
  assert.equal(result.targetStillOpen,false);
  assert.deepEqual(JSON.parse(JSON.stringify(result.tabs)),[]);
  assert.match(result.error,/connection refused/);
});
