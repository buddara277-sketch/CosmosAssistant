import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadOrCreateCosmosIdentity } from "../src/gateway.mjs";
import crypto from "node:crypto";

test("Cosmos OpenClaw device identity is stable and Ed25519", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cosmos-openclaw-"));
  try {
    const first = loadOrCreateCosmosIdentity(dir);
    const second = loadOrCreateCosmosIdentity(dir);
    assert.equal(first.deviceId, second.deviceId);
    assert.equal(first.publicKeyPem, second.publicKeyPem);
    assert.equal(first.privateKeyPem, second.privateKeyPem);
    const signature = crypto.sign(null, Buffer.from("cosmos-test"), crypto.createPrivateKey(first.privateKeyPem));
    assert.equal(crypto.verify(null, Buffer.from("cosmos-test"), crypto.createPublicKey(first.publicKeyPem), signature), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
