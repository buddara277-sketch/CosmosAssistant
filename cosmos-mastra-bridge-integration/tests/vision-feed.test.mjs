import test from "node:test";
import assert from "node:assert/strict";
import { createVisionFeed } from "../scripts/vision-feed.mjs";
function response(chunks){return{ok:true,status:200,body:(async function*(){for(const chunk of chunks){yield new TextEncoder().encode(chunk);await new Promise(r=>setTimeout(r,5));}})()};}
test("SSE feed publishes the latest frame and sequence",async()=>{
 const payload={sequence:7,dataUrl:"data:image/jpeg;base64,/9j/2Q==",width:640,height:360,sourceWidth:1280,sourceHeight:720,capturedAt:new Date().toISOString()};
 const block="event: frame\nid: 7\ndata: "+JSON.stringify(payload)+"\n\n",original=globalThis.fetch;
 globalThis.fetch=async()=>response([block.slice(0,24),block.slice(24)]);
 try{const feed=createVisionFeed({url:"http://127.0.0.1:47821/api/vision/stream",getToken:()=>"test-token",reconnectMs:10000});feed.start();const frame=await feed.waitForNext(0,1000);assert.equal(frame.sequence,7);assert.equal(frame.width,640);assert.equal(feed.status().hasFreshFrame,true);feed.stop();}
 finally{globalThis.fetch=original;}
});
test("wait timeout does not invent a frame",async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>({ok:true,status:200,body:(async function*(){await new Promise(()=>{});})()});
 try{const feed=createVisionFeed({url:"http://127.0.0.1/stream",getToken:()=>"x"});feed.start();assert.equal(await feed.waitForNext(99,250),null);feed.stop();}
 finally{globalThis.fetch=original;}
});
