import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = relative => readFile(path.join(root, relative), "utf8");

test("desktop input uses SendInput for mouse, keyboard, and Unicode text", async () => {
  const script = await read("windows-bridge/desktop-input.ps1");
  assert.match(script, /DllImport\("user32\.dll", SetLastError=true\)\]\s*public static extern uint SendInput/);
  assert.match(script, /ClickLeft\(\)/);\n  assert.match(script, /ClickRight\(\)/);\n  assert.match(script, /ScrollWheel\(int delta\)/);\n  assert.match(script, /SetCursorPos\(int X, int Y\)/);
  assert.match(script, /PressVirtualKey\(ushort key\)/);
  assert.match(script, /PressChord\(ushort modifier, ushort key\)/);
  for (const key of ["ENTER", "BACKSPACE", "CTRL\\+A", "CTRL\\+V"]) assert.match(script, new RegExp(key));
  assert.match(script, /SendUnicodeText\(string value\)/);
  assert.doesNotMatch(script, /mouse_event|keybd_event|WScript\.Shell/);
  assert.match(script, /dispatchComplete=\$true/);
  assert.match(script, /DESKTOP_ACTION_UNVERIFIED/);
});

test("visual desktop fallback is explicitly documented for the agent", async () => {
  const agent = await read("cosmos-mastra-bridge-integration/scripts/mastra-http.mjs");
  const bridge = await read("windows-bridge/server.js");
  assert.match(agent, /резервный визуальный цикл/);
  assert.match(agent, /inspect_desktop_screen/);
  assert.match(agent, /координатами x\/y в пикселях именно этого JPEG-кадра/);
  assert.match(agent, /desktop_action type_text/);
  assert.match(agent, /Не используй координаты из старого кадра/);
  assert.match(bridge, /Резервное визуальное управление рабочим столом Windows/);
  assert.match(bridge, /"move", "click", "click_right", "scroll", "press_key", "type_text"/);\n  assert.match(bridge, /click_right/);
  assert.match(bridge, /String\(args.key \|\| ""\)\.toUpperCase\(\) === "ENTER"/);
});
