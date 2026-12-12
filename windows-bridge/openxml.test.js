"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const openXml=require("./openxml");
test("DOCX is generated and reopened without Microsoft Word",()=>{
 const bytes=openXml.makeDocx("Проверка Cosmos","Создание Word.\nСохранение документа.\nПовторное открытие.");
 assert.ok(bytes.length>100);
 const text=openXml.readDocx(bytes);
 assert.match(text,/Проверка Cosmos/);
 assert.match(text,/Создание Word\./);
 assert.match(text,/Повторное открытие\./);
});
test("XLSX preserves multiple sheets, headers, text and numeric cells without Excel",()=>{
 const input=[
  {name:"Данные",headers:["Товар","Количество","Цена"],rows:[["Стол",2,1500],["Стул",4,700]],formulas:[{cell:"D2",formula:"=B2*C2"}],autoFilter:true,freezeHeader:true},
  {name:"Итоги",headers:["Показатель","Значение"],rows:[["Всего",6]],autoFilter:true,freezeHeader:true}
 ];
 const bytes=openXml.makeXlsx(input);
 assert.ok(bytes.length>100);
 const sheets=openXml.readXlsx(bytes);
 assert.equal(sheets.length,2);
 assert.equal(sheets[0].name,"Данные");
 assert.deepEqual(sheets[0].rows,[["Товар","Количество","Цена"],["Стол","2","1500","=B2*C2"],["Стул","4","700"]]);
 assert.equal(sheets[1].name,"Итоги");
 assert.deepEqual(sheets[1].rows,[["Показатель","Значение"],["Всего","6"]]);
});
test("invalid or truncated Office Open XML is rejected",()=>{
 assert.throws(()=>openXml.readDocx(Buffer.from("not a zip")),/ZIP/);
 assert.throws(()=>openXml.readXlsx(Buffer.from("not a zip")),/ZIP/);
});
