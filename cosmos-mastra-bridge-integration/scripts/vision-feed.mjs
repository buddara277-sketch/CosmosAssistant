"use strict";
export function createVisionFeed({url,getToken,reconnectMs=1500,maxFrameAgeMs=6000}={}) {
 if(!url||typeof getToken!=="function") throw new TypeError("Vision feed requires url and getToken.");
 let running=false,controller=null,latest=null,lastError=null,reconnects=0;
 const waiters=new Set();
 function getLatest(){if(!latest)return null;const ageMs=Date.now()-latest.receivedAt;return ageMs>maxFrameAgeMs?null:{...latest,ageMs};}
 function publish(frame){
  const sequence=Number(frame.sequence)||0;if(latest&&sequence<=latest.sequence)return;
  latest={sequence,dataUrl:frame.dataUrl,mimeType:"image/jpeg",width:Number(frame.width)||0,height:Number(frame.height)||0,sourceWidth:Number(frame.sourceWidth)||Number(frame.width)||0,sourceHeight:Number(frame.sourceHeight)||Number(frame.height)||0,capturedAt:frame.capturedAt||null,receivedAt:Date.now()};
  lastError=null;
  for(const waiter of [...waiters])if(sequence>waiter.afterSequence){waiters.delete(waiter);clearTimeout(waiter.timer);waiter.resolve(getLatest());}
 }
 async function consume(response){
  const decoder=new TextDecoder();let buffer="";
  for await(const chunk of response.body){
   buffer+=decoder.decode(chunk,{stream:true});if(buffer.length>12*1024*1024)buffer=buffer.slice(-2*1024*1024);
   let boundary;while((boundary=buffer.indexOf("\n\n"))>=0){
    const block=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
    const data=block.split("\n").filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trim()).join("\n");
    if(!data)continue;try{const frame=JSON.parse(data);if(typeof frame.dataUrl==="string"&&frame.dataUrl.startsWith("data:image/jpeg;base64,")&&frame.dataUrl.length<=3*1024*1024)publish(frame);}catch{}
   }
  }
 }
 async function run(){
  while(running){try{
   const token=String(getToken()||"");if(!token)throw new Error("Bridge token is not available.");
   controller=new AbortController();const response=await fetch(url,{headers:{Authorization:"Bearer "+token,Accept:"text/event-stream"},signal:controller.signal});
   if(!response.ok||!response.body)throw new Error("Vision stream HTTP "+response.status);
   reconnects=0;await consume(response);if(running)throw new Error("Vision stream closed by Bridge.");
  }catch(error){if(!running||error?.name==="AbortError")break;lastError=String(error?.message||error);reconnects++;await new Promise(resolve=>{const timer=setTimeout(resolve,reconnectMs);timer.unref?.();});}finally{controller=null;}}
 }
 function start(){if(running)return status();running=true;void run();return status();}
 function stop(){running=false;controller?.abort();for(const w of waiters){clearTimeout(w.timer);w.resolve(null);}waiters.clear();return status();}
 function waitForNext(afterSequence=0,timeoutMs=10000){
  const after=Math.max(0,Number(afterSequence)||0),current=getLatest();if(current&&current.sequence>after)return Promise.resolve(current);
  return new Promise(resolve=>{const w={afterSequence:after,resolve,timer:null};w.timer=setTimeout(()=>{waiters.delete(w);resolve(getLatest());},Math.max(250,Math.min(15000,Number(timeoutMs)||10000)));w.timer.unref?.();waiters.add(w);});
 }
 function status(){const frame=getLatest();return{connected:running&&!lastError,running,hasFreshFrame:Boolean(frame),sequence:latest?.sequence||0,ageMs:frame?.ageMs??null,reconnects,waitingConsumers:waiters.size,lastError};}
 return{start,stop,getLatest,waitForNext,status};
}
