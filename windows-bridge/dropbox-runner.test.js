"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {parseTask,resultMarkdown}=require("./dropbox-runner");
const { _test }=require("./dropbox-client");
test("parseTask accepts a valid task",()=>{const f=String.fromCharCode(96).repeat(3);const t=parseTask(f+"json\n{\"id\":\"test_task_0001\",\"message\":\"Проверь связь\"}\n"+f);assert.equal(t.id,"test_task_0001");});
test("parseTask rejects missing JSON",()=>assert.throws(()=>parseTask("# Нет JSON"),/нет JSON-блока/));
test("parseTask rejects invalid ID and empty message",()=>{const f=String.fromCharCode(96).repeat(3);assert.throws(()=>parseTask(f+"json\n{\"id\":\"x\",\"message\":\"test\"}\n"+f),/task.id/);assert.throws(()=>parseTask(f+"json\n{\"id\":\"valid_task_01\",\"message\":\"\"}\n"+f),/message/);});
test("pending confirmation is not reported as completed",()=>{const r=resultMarkdown({id:"test_task_0001"},{text:"Ожидает",pendingConfirmation:{id:"p1",summary:"Подтвердить"} },"awaiting_confirmation");assert.match(r,/awaiting_confirmation/);assert.match(r,/Требуется подтверждение/);});
test("Dropbox header JSON escapes non-ASCII",()=>{const v=_test.headerJson({path:"/Папка/файл.paper"});assert.match(v,/\\u041f/);assert.doesNotMatch(v,/Папка/);});

test("parseTask accepts plain JSON lines exported from Paper",()=>{const t=parseTask('{
  "id": "chat_link_test_01",
  "message": "Проверь доступность Bridge"
}');assert.equal(t.id,"chat_link_test_01");assert.equal(t.message,"Проверь доступность Bridge");});
test("parseTask accepts JSON after a Paper title",()=>{const t=parseTask('# COSMOS_TASK_chat_link_test_01

{
  "id": "chat_link_test_01",
  "message": "Проверь доступность Bridge"
}');assert.equal(t.id,"chat_link_test_01");});
test("parseTask ignores braces inside JSON strings",()=>{const t=parseTask('{
  "id": "test_task_0001",
  "message": "Текст с фигурными скобками {не JSON} и кавычкой \\""
}');assert.equal(t.id,"test_task_0001");});
test("parseTask reports malformed plain JSON",()=>assert.throws(()=>parseTask('{
  "id": "test_task_0001",
  "message": "broken"
'),/синтаксическую ошибку/));
