import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const vision = require("../vision-runtime.js");
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
const frame = (data=jpeg) => ({dataUrl:"data:image/jpeg;base64,"+data,width:2,height:2,sourceWidth:2,sourceHeight:2});

test("vision runtime publishes changed frames with monotonic sequence numbers", () => {
  const first=vision.setFrame(frame());
  const second=vision.setFrame(frame());
  assert.equal(first.changed,true);
  assert.equal(second.changed,false);
  assert.equal(second.sequence,first.sequence);
  const changed=vision.setFrame(frame(Buffer.from([0xff,0xd8,0xff,0x00,0xff,0xd9]).toString("base64")));
  assert.equal(changed.changed,true);
  assert.equal(changed.sequence,first.sequence+1);
});

test("vision runtime streams the latest frame and subsequent changed frames", () => {
  const chunks=[];
  const listeners=new Map();
  const response={
    destroyed:false,
    write(chunk){chunks.push(String(chunk));return true},
    on(name,fn){listeners.set(name,fn);return this},
    off(name){listeners.delete(name);return this}
  };
  const stop=vision.subscribeFrames(response);
  assert.ok(chunks.some(x=>x.includes("event: frame\\nid: ")));
  assert.ok(chunks.some(x=>x.includes("event: frame\\nid: ") && x.includes("\\ndata: ")));
  const next=vision.setFrame(frame(Buffer.from([0xff,0xd8,0xff,0x01,0xff,0xd9]).toString("base64")));
  assert.equal(next.changed,true);
  assert.ok(chunks.length>=2);
  assert.ok(chunks.at(-1).includes('"sequence":'+next.sequence));
  stop();
  assert.equal(vision.status().streamClients,0);
});

test("vision status exposes persistent stream diagnostics", () => {
  const status=vision.status();
  assert.equal(typeof status.sequence,"number");
  assert.equal(typeof status.framesSeen,"number");
  assert.equal(typeof status.framesPublished,"number");
  assert.equal(typeof status.streamClients,"number");
  assert.equal(status.captureIntervalMs,500);
});
