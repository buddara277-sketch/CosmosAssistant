"use strict";
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {spawnSync}=require("node:child_process");
if(process.platform!=="win32"){
  process.stdout.write("PowerShell parser check skipped: this check runs in the Windows CI job.\n");
  process.exit(0);
}
const source=fs.readFileSync(path.join(__dirname,"server.js"),"utf8");
function extract(name){
  if(name==="SCREEN_POINT_INSPECTION"){
    const start=source.indexOf("function inspectScreenPoint");
    const end=source.indexOf("function classifyScreenPointRisk",start);
    if(start<0||end<0)throw new Error("Не найден скрипт диагностики элемента под курсором.");
    const block=source.slice(start,end);
    const match=block.match(/let script\\s*=\\s*("(?:\\\\.|[^"\\\\])*");/);
    if(!match)throw new Error("Не удалось извлечь PowerShell-скрипт SCREEN_POINT_INSPECTION");
    return JSON.parse(match[1]).replace("__X__","10").replace("__Y__","10");
  }
  if(name==="READ_OFFICE_SCRIPT"){
    const match=source.match(/const READ_OFFICE_SCRIPT\s*=\s*("(?:\\.|[^"\\])*");/);
    if(!match)throw new Error("Не найден PowerShell-скрипт "+name);
    return JSON.parse(match[1]);
  }
  const re=new RegExp("const\\s+"+name+"\\s*=\\s*String\\.raw\\x60([\\s\\S]*?)\\x60;");
  const match=source.match(re);
  if(!match)throw new Error("Не найден PowerShell-скрипт "+name);
  return match[1];
}
const scripts=["READ_OFFICE_SCRIPT","CREATE_PPT_SCRIPT","SCREEN_POINT_INSPECTION"];
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cosmos-office-parse-"));
const checker=path.join(dir,"check.ps1");
const checkerSource=[
  "param([string]$Path)",
  "$tokens=$null",
  "$errors=$null",
  "[System.Management.Automation.Language.Parser]::ParseFile($Path,[ref]$tokens,[ref]$errors) | Out-Null",
  "if($errors.Count -gt 0){",
  "  foreach($item in $errors){Write-Output (\"Line {0}, Column {1}: {2}\" -f $item.Extent.StartLineNumber,$item.Extent.StartColumnNumber,$item.Message)}",
  "  exit 1",
  "}"
].join("\n");
fs.writeFileSync(checker,checkerSource,{encoding:"utf8"});
try{
  for(const name of scripts){
    const file=path.join(dir,name+".ps1");
    fs.writeFileSync(file,String.fromCharCode(0xFEFF)+extract(name),{encoding:"utf8"});
    const result=spawnSync("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",checker,file],{encoding:"utf8",windowsHide:true,timeout:30000});
    if(result.error)throw result.error;
    if(result.status!==0)throw new Error(name+" PowerShell ParserError:\n"+String(result.stdout||"")+String(result.stderr||""));
    process.stdout.write("PowerShell syntax OK: "+name+"\n");
  }
}finally{fs.rmSync(dir,{recursive:true,force:true});}
