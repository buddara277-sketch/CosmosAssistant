import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bridge=readFileSync(new URL("../server.js",import.meta.url),"utf8");
const uia=readFileSync(new URL("../browser-uia.ps1",import.meta.url),"utf8");
const mastra=readFileSync(new URL("../../cosmos-mastra-bridge-integration/scripts/mastra-http.mjs",import.meta.url),"utf8");

test("desktop UIA enumerates visible windows across processes without changing Edge-only mode",()=>{
  assert.match(uia,/\$desktopMode=\(\$p\.args\.desktopMode -eq \$true\)/);
  assert.match(uia,/\$allowed=if\(\$desktopMode\)\{\$true\}else\{\$edgeIds\.Contains\(\$procId\)\}/);
  assert.match(uia,/'list_windows'\s*\{/);
  assert.match(uia,/processName=\$processName;pid=\$w\.Pid;hwnd=/);
  assert.match(uia,/foreground=\(\$w\.Hwnd -eq \$foregroundHwnd -and \$w\.Pid -eq \[int\]\$foregroundPid\)/);
  assert.match(uia,/if\(\$desktopMode\)\{throw 'Не найдено видимых окон рабочего стола Windows\.'/);
});

test("desktop UIA tools are exposed through the existing allow-listed Bridge catalog",()=>{
  for(const name of ["get_desktop_windows","get_desktop_controls","click_desktop_control","type_desktop_control","press_desktop_key","scroll_desktop_control"]){
    assert.match(bridge,new RegExp('name: "'+name+'"'));
    assert.match(bridge,new RegExp('name === "'+name+'"'));
  }
  assert.match(bridge,/browserUia\.run\("snapshot", \{ \.\.\.args, desktopMode: true \}\)/);
  assert.match(bridge,/browserUia\.run\("click", \{ \.\.\.args, desktopMode: true \}, context\)/);
  assert.match(bridge,/browserUia\.run\("type", \{ \.\.\.args, desktopMode: true \}, context\)/);
});

test("desktop mutations preserve foreground, process ownership and readback checks",()=>{
  const clickStart=uia.indexOf("'click' {");
  const typeStart=uia.indexOf("'type' {",clickStart);
  const keyStart=uia.indexOf("'press_key' {",typeStart);
  const click=uia.slice(clickStart,typeStart);
  const type=uia.slice(typeStart,keyStart);
  const key=uia.slice(keyStart,uia.indexOf("'scroll' {",keyStart));
  assert.match(click,/Assert-TargetWindowForeground 'click'/);
  assert.match(click,/Assert-ElementBelongsToTarget \$el/);
  assert.match(click,/CONFIRMATION_REQUIRED/);
  assert.match(type,/Assert-TargetWindowForeground 'type'/);
  assert.match(type,/Assert-ElementBelongsToTarget \$afterEl/);
  assert.match(type,/Find-CurrentElementByRuntimeId/);
  assert.match(type,/INPUT_READBACK_MISMATCH/);
  assert.match(type,/-not \$_.Current\.IsPassword/);
  assert.match(uia,/\$editable=if\(\$desktopMode\)\{\$type -in @\('ControlType\.Edit','ControlType\.Document'\)\}/);
  assert.match(uia,/\$textPattern=\$el\.GetCurrentPattern\(\[System\.Windows\.Automation\.TextPattern\]::Pattern\)/);
  assert.match(type,/INPUT_READBACK_UNAVAILABLE/);
  assert.match(key,/Assert-TargetWindowForeground 'press_key'/);
  assert.match(key,/CONFIRMATION_REQUIRED/);
});

test("Mastra treats desktop UIA operations as mutations and invalidates stale observations",()=>{
  assert.match(mastra,/click_desktop_control","type_desktop_control","press_desktop_key","scroll_desktop_control"/);
});

test("Mastra exposes screenshot inspection as a separate vision-only GigaChat request",()=>{
  assert.match(mastra,/tools\.inspect_desktop_screen=createTool\(/);
  assert.match(mastra,/bridge\("\/api\/vision\/frame\?timeoutMs=5000"\)/);
  assert.match(mastra,/uploadAttachment\(\{name:frameName,dataUrl:frameDataUrl\}\)/);
  assert.match(mastra,/frameBytes=await ensureJpeg\(Buffer\.from\(frame\.dataUrl\.slice\("data:image\/jpeg;base64,"\.length\),"base64"\)\)/);
  assert.match(mastra,/framePath=path\.join\(OUTPUT_DIR,frameName\)/);
  assert.match(mastra,/activeTask\.images\.push\(\{id:randomUUID\(\),fileName:frameName,mimeType:"image\/jpeg",dataUrl:frameDataUrl\}\)/);
  assert.match(mastra,/requestGigaChatAttachments\(prompt,\[\],\[uploaded\],false\)/);
  assert.match(mastra,/finally\{\s*if\(uploaded\?\.id\)\{try\{await deleteAttachment\(uploaded\.id\)/);
  assert.match(mastra,/async function deleteAttachment\(id\)/);
  assert.match(mastra,/Для визуального осмотра рабочего стола используй inspect_desktop_screen/);
});
