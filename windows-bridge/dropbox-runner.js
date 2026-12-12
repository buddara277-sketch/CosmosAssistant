"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {getAccessToken,listFolder,exportPaper,uploadText,moveFile}=require("./dropbox-client");
const ROOT="/CosmosAssistant-Bridge",INBOX=ROOT+"/inbox",PROCESSING=ROOT+"/processing",OUTBOX=ROOT+"/outbox",DONE=ROOT+"/done",FAILED=ROOT+"/failed";
const DATA_DIR=path.join(os.homedir(),".cosmos-pc-bridge"),TOKEN_FILE=path.join(DATA_DIR,"access-token"),LOG_DIR=path.join(DATA_DIR,"logs"),LOG_FILE=path.join(LOG_DIR,"dropbox-runner.log");
const BRIDGE_URL="http://127.0.0.1:"+(process.env.COSMOS_BRIDGE_PORT||"47821");
const POLL_MS=Math.max(2000,Number(process.env.COSMOS_DROPBOX_POLL_MS||5000)),TIMEOUT_MS=Math.max(60000,Number(process.env.COSMOS_TASK_TIMEOUT_MS||900000));
let busy=false,stopping=false;
function log(message,level="INFO"){
  const line=new Date().toISOString()+" ["+level+"] "+String(message);
  console.log(line);
  try{fs.mkdirSync(LOG_DIR,{recursive:true});fs.appendFileSync(LOG_FILE,line+"\n","utf8");}catch(e){console.error("Не удалось записать локальный журнал:",e.message);}
}
function extractJsonObjects(source){
  const found=[];
  for(let start=0;start<source.length;start++){
    if(source[start]!=="{")continue;
    let depth=0,inString=false,escaped=false;
    for(let i=start;i<source.length;i++){
      const ch=source[i];
      if(inString){if(escaped)escaped=false;else if(ch==="\\")escaped=true;else if(ch==='"')inString=false;continue;}
      if(ch==='"'){inString=true;continue;}
      if(ch==="{")depth++;
      else if(ch==="}"&&--depth===0){found.push(source.slice(start,i+1));break;}
    }
  }
  return found;
}
function parseTask(markdown){
  const source=String(markdown??""),fence=String.fromCharCode(96).repeat(3);
  const fenced=new RegExp(fence+"json\\s*([\\s\\S]*?)"+fence,"i").exec(source);
  let task=null,hadJsonCandidate=false;
  const candidates=fenced?[fenced[1].trim()]:[source.trim(),...extractJsonObjects(source)];
  for(const candidate of candidates){
    if(!candidate)continue;
    let parsed;
    try{parsed=JSON.parse(candidate);}catch{if(candidate.startsWith("{"))hadJsonCandidate=true;continue;}
    hadJsonCandidate=true;
    if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed)){task=parsed;break;}
    if(fenced)throw new Error("Задача должна быть JSON-объектом.");
  }
  if(!task){if(hadJsonCandidate)throw new Error("JSON-блок задачи содержит синтаксическую ошибку или не является объектом.");throw new Error("В Paper-документе нет JSON-блока задачи.");}
  if(typeof task.id!=="string"||!/^[a-zA-Z0-9_-]{8,80}$/.test(task.id))throw new Error("Некорректный task.id.");
  if(typeof task.message!=="string"||!task.message.trim()||task.message.length>15000)throw new Error("Поле message должно содержать от 1 до 15000 символов.");
  return task;
}
function bridgeToken(){const v=fs.readFileSync(TOKEN_FILE,"utf8").trim();if(!v)throw new Error("Локальный токен Bridge пуст.");return v;}
async function callBridge(task){
  const r=await fetch(BRIDGE_URL+"/api/assistant/chat",{method:"POST",headers:{authorization:"Bearer "+bridgeToken(),"content-type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:task.message}]}),signal:AbortSignal.timeout(TIMEOUT_MS)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error("Bridge HTTP "+r.status+": "+(d.error||d.message||JSON.stringify(d)||"ошибка выполнения"));
  return d;
}
function resultMarkdown(task,r,status){
  const lines=["# Результат CosmosAssistant","","- Задача: "+task.id,"- Статус: "+status,"- Время: "+new Date().toISOString(),"","## Ответ","",String(r.text||"Bridge не вернул текстовый ответ.")];
  if(r.pendingConfirmation)lines.push("","## Требуется подтверждение","Подтверждение не выполнено. ID: "+r.pendingConfirmation.id,String(r.pendingConfirmation.summary||""));
  if(Array.isArray(r.actions)&&r.actions.length){lines.push("","## Действия");for(const a of r.actions)lines.push("- "+(a.ok?"Выполнено: ":"Ошибка: ")+String(a.summary||a.name||"действие"));}
  if(Array.isArray(r.files)&&r.files.length){lines.push("","## Файлы");for(const f of r.files)lines.push("- "+String(f.path||f.name||""));}
  lines.push("","## Технические данные","Модель: "+String(r.model||"не указана"),"Провайдер: "+String(r.provider||"не указан"),"Токены: "+JSON.stringify(r.usage||{}));
  return lines.join("\n")+"\n";
}
function errorMarkdown(name,stage,error){
  const lines=["# Ошибка CosmosAssistant Dropbox Runner","","- Файл: "+name,"- Этап: "+stage,"- Время: "+new Date().toISOString(),"- PID Runner: "+process.pid,"","## Ошибка","",String(error&&error.message||error)];
  if(error&&error.stack)lines.push("","## Stack trace","",String(error.stack).slice(0,6000));
  return lines.join("\n")+"\n";
}
async function processFile(file,folder){
  const source=file.path_display||file.path,name=file.name||path.basename(source),m=name.match(/^COSMOS_TASK_([a-zA-Z0-9_-]{8,80})\\.paper$/i);
  if(!m)return;
  const id=m[1],processing=PROCESSING+"/"+name;
  let stage="move_to_processing";
  try{
    if(folder!==PROCESSING)await moveFile(source,processing);
    stage="export_paper";
    const paper=await exportPaper(processing);
    stage="parse_task";
    const task=parseTask(paper.text);
    if(task.id!==id)throw new Error("task.id не совпадает с именем документа.");
    stage="call_bridge";
    const result=await callBridge(task),status=result.pendingConfirmation?"awaiting_confirmation":(result.limitReached?"completed_with_limit":"completed");
    stage="write_result";
    await uploadText(OUTBOX+"/result-"+id+".md",resultMarkdown(task,result,status));
    if(!result.pendingConfirmation){stage="move_to_done";await moveFile(processing,DONE+"/"+name);}
    log("Задача "+id+": "+status);
  }catch(error){error.cosmosStage=stage;error.cosmosTaskId=id;error.cosmosTaskName=name;throw error;}
}
async function tick(){
  if(busy||stopping)return;
  busy=true;
  try{
    await getAccessToken();
    const files=await listFolder(INBOX);
    if(!files.length)log("Очередь проверена: задач нет.");
    for(const f of files){
      if(stopping)break;
      const source=f.path_display||f.path,name=f.name||path.basename(source);
      try{await processFile(f,INBOX);}
      catch(error){
        const stage=error.cosmosStage||"queue_processing";
        log("Задача "+name+" завершилась ошибкой на этапе "+stage+": "+String(error.message||error),"ERROR");
        try{
          const id=error.cosmosTaskId||((name.match(/^COSMOS_TASK_([a-zA-Z0-9_-]{8,80})\\.paper$/i)||[])[1]||"unknown");
          const report=errorMarkdown(name,stage,error);
          fs.mkdirSync(LOG_DIR,{recursive:true});
          fs.writeFileSync(path.join(LOG_DIR,"last-error-"+id+".md"),report,"utf8");
          try{await uploadText(OUTBOX+"/error-"+id+"-"+Date.now()+".md",report);log("Диагностический отчёт загружен в "+OUTBOX);}
          catch(uploadError){log("Не удалось загрузить диагностический отчёт в Dropbox: "+uploadError.message,"ERROR");}
        }catch(reportError){log("Ошибка формирования отчёта: "+reportError.message,"ERROR");}
        try{await moveFile(PROCESSING+"/"+name,FAILED+"/"+name);log("Файл перемещён в failed: "+name,"WARN");}
        catch(moveError){log("Не удалось переместить "+name+" в failed: "+moveError.message,"ERROR");}
      }
    }
  }catch(error){log("Цикл Runner: "+String(error.message||error),"ERROR");}
  finally{busy=false;}
}
async function main(){
  if(process.platform!=="win32")throw new Error("Dropbox Runner предназначен для Windows.");
  log("CosmosAssistant Dropbox Runner запущен. PID "+process.pid);
  log("Очередь: "+INBOX);
  log("Bridge: "+BRIDGE_URL);
  await getAccessToken();
  log("Dropbox OAuth подключён.");
  await tick();
  const timer=setInterval(tick,POLL_MS);
  const stop=()=>{stopping=true;clearInterval(timer);log("Runner остановлен.");};
  process.on("SIGINT",stop);process.on("SIGTERM",stop);
}
if(require.main===module)main().catch(e=>{log(e.message,"FATAL");process.exitCode=1;});
module.exports={parseTask,resultMarkdown,errorMarkdown,extractJsonObjects};
