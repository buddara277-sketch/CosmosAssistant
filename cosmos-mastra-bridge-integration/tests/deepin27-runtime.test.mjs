import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDeepin27Runtime } from "../scripts/deepin27-runtime.mjs";

test("global memory persists and rejects credentials", async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"cosmos-memory-"));
 try{
  const runtime=createDeepin27Runtime({workspace:dir});
  await runtime.remember({key:"language",value:"Русский"});
  assert.equal((await runtime.readMemory())[0].value,"Русский");
  await assert.rejects(()=>runtime.remember({key:"API key",value:"abc"}),/Секреты/);
  assert.deepEqual(await runtime.forget("language"),{removed:1});
 }finally{await rm(dir,{recursive:true,force:true})}
});
test("saved skills are matched by explicit trigger words",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"cosmos-skills-"));
 try{
  const runtime=createDeepin27Runtime({workspace:dir});
  await runtime.saveSkill({name:"Сводка товаров",description:"Собрать сводку",triggers:["сводка товаров"],steps:["Открыть таблицу","Проверить строки"]});
  assert.match(await runtime.contextForPrompt("Сделай сводка товаров"),/Открыть таблицу/);
  assert.doesNotMatch(await runtime.contextForPrompt("Открой блокнот"),/Открыть таблицу/);
 }finally{await rm(dir,{recursive:true,force:true})}
});
