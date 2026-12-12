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
  assert.match(source,/mayHaveCompleted:true/);
});
test("CLICK_BLOCKED includes the element that intercepted the click",()=>{
  assert.match(source,/CLICK_BLOCKED: точка клика перекрыта другим элементом\.",blocker/);
  assert.match(source,/result&&result.blocker/);
});
test("Office PowerShell scripts are written with a UTF-8 BOM",()=>{
  assert.match(source,/writeFile\(sp,"\\uFEFF"\+script/);
});
