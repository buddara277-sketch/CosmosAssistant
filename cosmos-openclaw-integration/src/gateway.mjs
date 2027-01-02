import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { GatewayClient } from "@openclaw/gateway-client";
import { PROTOCOL_VERSION } from "@openclaw/gateway-protocol/version";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_DIR = process.env.LOCALAPPDATA\n  ? path.join(process.env.LOCALAPPDATA, "CosmosAssistant", "openclaw-state")\n  : path.join(os.homedir(), ".cosmosassistant", "openclaw-state");

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
}

function atomicWriteJson(file, value) {
  const dir = path.dirname(file);
  ensurePrivateDir(dir);
  const temp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") fs.chmodSync(temp, 0o600);
  fs.renameSync(temp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error("OpenClaw state file is unreadable or invalid: " + path.basename(file));
  }
}

function publicKeyRawBase64UrlFromPem(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return Buffer.from(der).subarray(-32).toString("base64url");
}

function createIdentity() {
  const pair = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const raw = Buffer.from(publicKeyRawBase64UrlFromPem(publicKeyPem), "base64url");
  return {
    deviceId: crypto.createHash("sha256").update(raw).digest("hex"),
    privateKeyPem,
    publicKeyPem
  };
}

export function loadOrCreateCosmosIdentity(stateDir = DEFAULT_STATE_DIR) {
  const file = path.join(stateDir, "device-identity.json");
  ensurePrivateDir(stateDir);
  const saved = readJson(file, null);
  if (saved?.deviceId && saved?.privateKeyPem && saved?.publicKeyPem) return saved;
  const identity = createIdentity();
  atomicWriteJson(file, identity);
  return identity;
}

function createTokenStorage(stateDir) {
  const file = path.join(stateDir, "device-tokens.json");
  const read = () => readJson(file, {});
  return {
    loadDeviceAuthToken({ deviceId, role }) {
      const row = read()[deviceId + ":" + role];
      return row?.token ? { token: row.token, scopes: row.scopes || [] } : null;
    },
    storeDeviceAuthToken({ deviceId, role, token, scopes, expectedToken }) {
      const data = read();
      const key = deviceId + ":" + role;
      const current = data[key]?.token ?? null;
      if (expectedToken !== undefined && current !== expectedToken) {
        throw new Error("OpenClaw device token changed concurrently; refusing overwrite.");
      }
      data[key] = { token, scopes, updatedAt: new Date().toISOString() };
      atomicWriteJson(file, data);
    },
    clearDeviceAuthToken({ deviceId, role, expectedToken }) {
      const data = read();
      const key = deviceId + ":" + role;
      const current = data[key]?.token;
      if (expectedToken !== undefined && current !== expectedToken) return;
      delete data[key];
      atomicWriteJson(file, data);
    }
  };
}

export function createCosmosGatewayClient({
  url = process.env.OPENCLAW_GATEWAY_URL || "ws://127.0.0.1:18789",
  token = process.env.OPENCLAW_GATEWAY_TOKEN,
  stateDir = process.env.COSMOS_OPENCLAW_STATE_DIR || DEFAULT_STATE_DIR,
  onEvent = () => {},
  onConnectError = () => {}
} = {}) {
  if (!token) throw new Error("OPENCLAW_GATEWAY_TOKEN is required; configure it locally, never in Git.");
  const identity = loadOrCreateCosmosIdentity(stateDir);
  const tokenStorage = createTokenStorage(stateDir);
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  let settled = false;
  const client = new GatewayClient({
    url,
    token,
    deviceIdentity: identity,
    hostDeps: {
      ...tokenStorage,
      signDevicePayload(privateKeyPem, payload) {
        return crypto.sign(null, Buffer.from(payload, "utf8"), crypto.createPrivateKey(privateKeyPem)).toString("base64url");
      },
      publicKeyRawBase64UrlFromPem
    },
    clientName: "webchat-ui",
    clientDisplayName: "CosmosAssistant",
    clientVersion: "0.1.0",
    platform: process.platform,
    deviceFamily: "desktop",
    mode: "webchat",
    role: "operator",
    scopes: ["operator.read", "operator.write", "operator.approvals"],
    minProtocol: PROTOCOL_VERSION,
    maxProtocol: PROTOCOL_VERSION,
    onEvent,
    onHelloOk(hello) {
      if (!settled) { settled = true; resolveReady(hello); }
    },
    onConnectError(error) {
      if (!settled) { settled = true; rejectReady(error); }
      onConnectError(error);
    }
  });
  return {
    client,
    ready,
    async connect(timeoutMs = 20000) {
      client.start();
      let timer;
      try {
        return await Promise.race([
          ready,
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out waiting for OpenClaw Gateway handshake.")), timeoutMs); })
        ]);
      } catch (error) {
        client.stop();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    request(method, params, options) {
      return client.request(method, params, options);
    },
    stop() {
      client.stop();
    }
  };
}

export function getDefaultOpenClawStateDir() {
  return process.env.COSMOS_OPENCLAW_STATE_DIR || DEFAULT_STATE_DIR;
}
