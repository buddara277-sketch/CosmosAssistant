"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vision = require("../vision-runtime");

test("vision frame cache accepts JPEG and exposes source display dimensions", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
  const result = vision.setFrame({
    dataUrl: "data:image/jpeg;base64," + jpeg,
    width: 1280,
    height: 720,
    sourceWidth: 1920,
    sourceHeight: 1080,
    capturedAt: Date.now()
  });
  assert.equal(result.ok, true);
  const frame = vision.getFrame();
  assert.equal(frame.mimeType, "image/jpeg");
  assert.equal(frame.width, 1280);
  assert.equal(frame.height, 720);
  assert.equal(frame.sourceWidth, 1920);
  assert.equal(frame.sourceHeight, 1080);
  assert.equal(vision.status().active, true);
});

test("vision frame cache rejects non-JPEG and malformed data URLs", () => {
  assert.throws(() => vision.setFrame({ dataUrl: "data:image/png;base64,AAAA" }), /JPEG/);
  assert.throws(() => vision.setFrame({ dataUrl: "not-an-image" }), /JPEG/);
});

test("vision stop clears the cached frame", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
  vision.setFrame({ dataUrl: "data:image/jpeg;base64," + jpeg, width: 1, height: 1 });
  assert.equal(vision.clearFrame().active, false);
  assert.throws(() => vision.getFrame(), /Зрение не включено/);
});
