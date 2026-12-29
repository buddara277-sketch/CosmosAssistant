import test from "node:test";
import assert from "node:assert/strict";
import { ensureJpeg } from "../../cosmos-mastra-bridge-integration/scripts/image-jpeg.mjs";

test("valid JPEG bytes pass through without re-encoding", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const result = await ensureJpeg(jpeg);
  assert.equal(result, jpeg);
});

test("unknown image formats are rejected instead of being saved under a .jpg name", async () => {
  await assert.rejects(
    () => ensureJpeg(Buffer.from("not-an-image")),
    error => error.code === "GIGACHAT_IMAGE_FORMAT"
  );
});

test("PNG conversion requires the native Windows JPEG encoder", async () => {
  const pngHeader = Buffer.from("89504e470d0a1a0a", "hex");
  if (process.platform === "win32") return;
  await assert.rejects(
    () => ensureJpeg(pngHeader),
    error => error.code === "JPEG_CONVERSION_PLATFORM_UNSUPPORTED"
  );
});
