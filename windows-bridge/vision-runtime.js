"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const browserUia = require("./browser-uia");
let latestFrame=null,captureProcess=null,captureBuffer="",captureError=null,restartTimer=null,stopping=false;
const frameSubscribers=new Set();
let frameSequence=0,framesSeen=0,framesPublished=0,lastFrameHash=null;
const MAX_FRAME_BYTES=2*1024*1024,MAX_FRAME_AGE_MS=6000,PREFIX="COSMOS_FRAME:";
function setFrame(input={}){
 const dataUrl=String(input.dataUrl||""),match=dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
 if(!match)throw Error("Кадр должен быть JPEG.");
 const bytes=Buffer.from(match[1],"base64");
 if(!bytes.length||bytes.length>MAX_FRAME_BYTES||!bytes.subarray(0,3).equals(Buffer.from([255,216,255]))||!bytes.subarray(-2).equals(Buffer.from([255,217])))throw Error("Некорректный JPEG-кадр.");
 const receivedAt=Date.now(),hash=crypto.createHash("sha256").update(bytes).digest("hex");
 latestFrame={dataUrl,bytes:bytes.length,width:Number(input.width)||0,height:Number(input.height)||0,sourceWidth:Number(input.sourceWidth)||Number(input.width)||0,sourceHeight:Number(input.sourceHeight)||Number(input.height)||0,capturedAt:Number(input.capturedAt)||receivedAt,receivedAt,hash};
 framesSeen++;captureError=null;
 const changed=hash!==lastFrameHash;if(changed){lastFrameHash=hash;frameSequence++;framesPublished++;publishFrame(latestFrame)}
 return {ok:true,bytes:bytes.length,sequence:frameSequence,changed,receivedAt:new Date(receivedAt).toISOString()};
}
function consume(chunk){
 captureBuffer+=chunk.toString("utf8");if(captureBuffer.length>5*1024*1024)captureBuffer=captureBuffer.slice(-1024*1024);
 let i;while((i=captureBuffer.indexOf("\n"))>=0){const line=captureBuffer.slice(0,i).trim();captureBuffer=captureBuffer.slice(i+1);if(!line.startsWith(PREFIX))continue;const f=line.slice(PREFIX.length).split(":");if(f.length!==5)continue;try{setFrame({sourceWidth:Number(f[0]),sourceHeight:Number(f[1]),width:Number(f[2]),height:Number(f[3]),dataUrl:"data:image/jpeg;base64,"+f[4],capturedAt:Date.now()})}catch(e){captureError=e.message}}
}

function publishFrame(frame){
 const payload=JSON.stringify({sequence:frameSequence,dataUrl:frame.dataUrl,mimeType:"image/jpeg",width:frame.width,height:frame.height,sourceWidth:frame.sourceWidth,sourceHeight:frame.sourceHeight,capturedAt:new Date(frame.capturedAt).toISOString(),receivedAt:new Date(frame.receivedAt).toISOString()});
 const packet="event: frame\nid: "+frameSequence+"\ndata: "+payload+"\n\n";
 for(const client of frameSubscribers){if(client.blocked||client.res.destroyed)continue;try{if(!client.res.write(packet))client.blocked=true}catch{frameSubscribers.delete(client)}}
}
function subscribeFrames(res){
 const client={res,blocked:false};frameSubscribers.add(client);
 const onDrain=()=>{client.blocked=false};
 const onClose=()=>{frameSubscribers.delete(client);res.off("drain",onDrain)};
 res.on("drain",onDrain);res.on("close",onClose);
 if(latestFrame){client.blocked=!res.write("event: frame\nid: "+frameSequence+"\ndata: "+JSON.stringify({sequence:frameSequence,dataUrl:latestFrame.dataUrl,mimeType:"image/jpeg",width:latestFrame.width,height:latestFrame.height,sourceWidth:latestFrame.sourceWidth,sourceHeight:latestFrame.sourceHeight,capturedAt:new Date(latestFrame.capturedAt).toISOString(),receivedAt:new Date(latestFrame.receivedAt).toISOString()})+"\n\n")}
 const heartbeat=setInterval(()=>{if(res.destroyed){clearInterval(heartbeat);frameSubscribers.delete(client);return}if(!client.blocked){try{client.blocked=!res.write(": keep-alive "+Date.now()+"\n\n")}catch{clearInterval(heartbeat);frameSubscribers.delete(client)}}},15000);
 heartbeat.unref?.();
 return ()=>{clearInterval(heartbeat);frameSubscribers.delete(client);res.off("drain",onDrain);res.off("close",onClose)};
}
function startCapture(){
 if(process.platform!=="win32"||captureProcess)return status();
 if(restartTimer)clearTimeout(restartTimer);restartTimer=null;stopping=false;
 latestFrame=null;captureError=null;
 const child=spawn("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-STA","-ExecutionPolicy","Bypass","-File",path.join(__dirname,"desktop-capture.ps1")],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
 captureProcess=child;captureBuffer="";
 child.stdout.on("data",consume);child.stderr.on("data",x=>{const s=x.toString("utf8").trim();if(s)captureError=s.slice(-1000)});
 child.once("error",e=>{captureError=e.message;if(captureProcess===child)captureProcess=null});
 child.once("close",code=>{if(captureProcess===child)captureProcess=null;if(!stopping){if(code!==0&&!captureError)captureError="Захват завершился с кодом "+code;restartTimer=setTimeout(startCapture,2500);restartTimer.unref?.()}});
 return status();
}
function stopCapture(){stopping=true;if(restartTimer)clearTimeout(restartTimer);restartTimer=null;const p=captureProcess;captureProcess=null;if(p&&!p.killed)p.kill();return status()}
function getFrame(){
 if(!latestFrame){const error=Error("Первый кадр экрана ещё не получен.");error.code="VISION_NOT_READY";error.details=status();throw error}
 if(Date.now()-latestFrame.receivedAt>MAX_FRAME_AGE_MS){const error=Error("Поток экрана устарел.");error.code="VISION_FRAME_STALE";error.details=status();throw error}
 return {dataUrl:latestFrame.dataUrl,mimeType:"image/jpeg",width:latestFrame.width,height:latestFrame.height,sourceWidth:latestFrame.sourceWidth,sourceHeight:latestFrame.sourceHeight,capturedAt:new Date(latestFrame.capturedAt).toISOString(),ageMs:Date.now()-latestFrame.receivedAt};
}
function clearFrame(){latestFrame=null;return status()}
function status(){const frameReady=!!latestFrame&&Date.now()-latestFrame.receivedAt<=MAX_FRAME_AGE_MS;return {active:frameReady,frameReady,captureRunning:!!captureProcess,captureError,width:frameReady?latestFrame.width:null,height:frameReady?latestFrame.height:null,ageMs:frameReady?Date.now()-latestFrame.receivedAt:null,sequence:frameSequence,framesSeen,framesPublished,streamClients:frameSubscribers.size,captureIntervalMs:500,error:captureError,mode:"persistent-jpeg-frame-stream"}}
async function waitForFrame(timeoutMs=5000){
 const deadline=Date.now()+Math.max(100,Math.min(15000,Number(timeoutMs)||5000));
 while(Date.now()<deadline){if(latestFrame&&Date.now()-latestFrame.receivedAt<=MAX_FRAME_AGE_MS)return getFrame();if(captureError&&!captureProcess){const e=Error("Захват экрана завершился с ошибкой: "+captureError);e.code="VISION_CAPTURE_FAILED";e.details=status();throw e}await new Promise(resolve=>setTimeout(resolve,100))}
 const e=Error("Не дождались первого кадра экрана за отведённое время.");e.code="VISION_NOT_READY";e.details=status();throw e
}
async function performDesktopAction(args={}){
 if(process.platform!=="win32")throw Error("Управление рабочим столом доступно только в Windows.");
 const action=String(args.action||""),payload={};
 if(action==="click"||action==="click_right"||action==="move"){const x=Number(args.x),y=Number(args.y);if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>10000||y>10000)throw Error("Некорректные координаты.");const f=getFrame();payload.action=action;payload.x=Math.round(x*(f.sourceWidth||f.width)/Math.max(1,f.width));payload.y=Math.round(y*(f.sourceHeight||f.height)/Math.max(1,f.height))}
 else if(action==="scroll"){const direction=String(args.direction||"");const amount=Number(args.amount||3);if(!["up","down"].includes(direction)||!Number.isInteger(amount)||amount<1||amount>10)throw Error("Прокрутка: direction up/down, amount от 1 до 10.");payload.action=action;payload.direction=direction;payload.amount=amount}
 else if(action==="press_key"){const key=String(args.key||"").toUpperCase();if(!new Set(["SPACE","TAB","ENTER","BACKSPACE","ESC","UP","DOWN","LEFT","RIGHT","CTRL+L","CTRL+F","CTRL+A","CTRL+V","MEDIA_PLAY_PAUSE","MEDIA_NEXT_TRACK","MEDIA_PREV_TRACK"]).has(key))throw Error("Клавиша не разрешена.");payload.action=action;payload.key=key}
 else if(action==="type_text"){const value=String(args.text||"");if(!value||value.length>500)throw Error("Текст должен содержать от 1 до 500 символов.");payload.action=action;payload.text=value}
 else throw Error("Разрешены move, click, click_right, scroll, press_key и type_text.");
 if(action==="click"){
  try{
   return await browserUia.run("click_at",{x:payload.x,y:payload.y,desktopMode:true},{confirmed:true});
  }catch(error){
   if(error.code!=="UIA_POINT_NOT_CLICKABLE")throw error;
   // Controls without a UIA invoke pattern continue through the native coordinate-input path.
  }
 }
 const script=(await fs.readFile(path.join(__dirname,"desktop-input.ps1"),"utf8")).replace("__PAYLOAD__",Buffer.from(JSON.stringify(payload),"utf8").toString("base64")),encoded=Buffer.from(script,"utf16le").toString("base64");
 return await new Promise((resolve,reject)=>{const c=spawn("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-STA","-EncodedCommand",encoded],{windowsHide:true});let out="",err="",done=false;const timer=setTimeout(()=>{if(done)return;done=true;c.kill();reject(Error("Операция Windows не завершилась за 8 секунд."))},8000);c.stdout.on("data",x=>out+=x.toString("utf8"));c.stderr.on("data",x=>err+=x.toString("utf8"));c.once("error",e=>{if(done)return;done=true;clearTimeout(timer);reject(e)});c.once("close",code=>{if(done)return;done=true;clearTimeout(timer);if(code!==0)reject(Error((err||out||"Ошибка Windows Input").trim().slice(0,1200)));else{let parsed=null;try{parsed=JSON.parse(out.trim())}catch{};if(parsed&&parsed.ok===false){const e=Error(parsed.error||"Действие рабочего стола отправлено, но результат не подтверждён. Проверь новый кадр экрана; не повторяй автоматически.");e.code=parsed.code||"DESKTOP_ACTION_UNVERIFIED";e.details=parsed;reject(e)}else resolve(parsed||{ok:false,action,verified:false,error:"Windows Input не вернул структурированное подтверждение."})}})});
}
module.exports={setFrame,getFrame,waitForFrame,clearFrame,status,startCapture,stopCapture,subscribeFrames,performDesktopAction};
