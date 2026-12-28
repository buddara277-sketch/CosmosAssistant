"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");

let latestFrame = null;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const MAX_FRAME_AGE_MS = 15000;

function setFrame(input = {}) {
  const dataUrl = String(input.dataUrl || "");
  const match = dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw new Error("Кадр должен быть JPEG в формате data URL.");
  const bytes = Buffer.from(match[1], "base64");
  if (!bytes.length || bytes.length > MAX_FRAME_BYTES) throw new Error("Кадр пуст или превышает 2 МБ.");
  if (!bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || !bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]))) {
    throw new Error("Содержимое кадра не является корректным JPEG.");
  }
  latestFrame = {
    dataUrl,
    bytes: bytes.length,
    width: Math.max(0, Math.min(10000, Number(input.width) || 0)),
    height: Math.max(0, Math.min(10000, Number(input.height) || 0)),
    sourceWidth: Math.max(0, Math.min(20000, Number(input.sourceWidth) || Number(input.width) || 0)),
    sourceHeight: Math.max(0, Math.min(20000, Number(input.sourceHeight) || Number(input.height) || 0)),
    capturedAt: Number(input.capturedAt) || Date.now(),
    receivedAt: Date.now()
  };
  return { ok: true, bytes: bytes.length, receivedAt: new Date(latestFrame.receivedAt).toISOString() };
}

function getFrame() {
  if (!latestFrame) throw new Error("Зрение не включено. Нажми кнопку «Зрение» и разреши показ экрана.");
  if (Date.now() - latestFrame.receivedAt > MAX_FRAME_AGE_MS) {
    latestFrame = null;
    throw new Error("Поток экрана устарел. Перезапусти режим «Зрение».");
  }
  return {
    dataUrl: latestFrame.dataUrl,
    mimeType: "image/jpeg",
    width: latestFrame.width,
    height: latestFrame.height,
    sourceWidth: latestFrame.sourceWidth,
    sourceHeight: latestFrame.sourceHeight,
    capturedAt: new Date(latestFrame.capturedAt).toISOString(),
    ageMs: Date.now() - latestFrame.receivedAt
  };
}

function clearFrame() {
  latestFrame = null;
  return status();
}

function status() {
  const active = Boolean(latestFrame && Date.now() - latestFrame.receivedAt <= MAX_FRAME_AGE_MS);
  return {
    active,
    width: active ? latestFrame.width : null,
    height: active ? latestFrame.height : null,
    ageMs: active ? Date.now() - latestFrame.receivedAt : null,
    mode: "browser-getDisplayMedia-sampled-frames"
  };
}

async function performDesktopAction(args = {}) {
  if (process.platform !== "win32") throw new Error("Управление рабочим столом доступно только в Windows.");
  const action = String(args.action || "");
  const payload = {};
  if (action === "click") {
    const x = Number(args.x), y = Number(args.y);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000) {
      throw new Error("Для клика нужны целые экранные координаты от 0 до 10000.");
    }
    const frame = getFrame();
    payload.action = action;
    payload.x = Math.round(x * (frame.sourceWidth || frame.width) / Math.max(1, frame.width));
    payload.y = Math.round(y * (frame.sourceHeight || frame.height) / Math.max(1, frame.height));
  } else if (action === "press_key") {
    const key = String(args.key || "").toUpperCase();
    const allowed = new Set(["SPACE", "TAB", "ESC", "UP", "DOWN", "LEFT", "RIGHT", "CTRL+L", "CTRL+F", "MEDIA_PLAY_PAUSE", "MEDIA_NEXT_TRACK", "MEDIA_PREV_TRACK"]);
    if (!allowed.has(key)) throw new Error("Клавиша не входит в безопасный список.");
    payload.action = action; payload.key = key;
  } else if (action === "type_text") {
    const value = String(args.text || "");
    if (!value || value.length > 500) throw new Error("Текст должен содержать от 1 до 500 символов.");
    payload.action = action; payload.text = value;
  } else {
    throw new Error("Разрешены действия click, press_key и type_text.");
  }

  const scriptPath = path.join(__dirname, "desktop-input.ps1");
  const script = (await fs.readFile(scriptPath, "utf8")).replace("__PAYLOAD__", Buffer.from(JSON.stringify(payload), "utf8").toString("base64"));
  const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
  return await new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", encodedCommand], { windowsHide: true });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true; child.kill();
      reject(new Error("Операция Windows не завершилась за 8 секунд."));
    }, 8000);
    child.stdout.on("data", chunk => stdout += chunk.toString("utf8"));
    child.stderr.on("data", chunk => stderr += chunk.toString("utf8"));
    child.once("error", error => {
      if (settled) return; settled = true; clearTimeout(timer); reject(error);
    });
    child.once("close", code => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (code !== 0) return reject(new Error((stderr || stdout || "Ошибка Windows Input").trim().slice(0, 1200)));
      resolve({ ok: true, action, output: stdout.trim().slice(-500) });
    });
  });
}

module.exports = { setFrame, getFrame, clearFrame, status, performDesktopAction };
