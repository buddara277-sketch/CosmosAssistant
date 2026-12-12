"use strict";
const zlib=require("node:zlib");
function escapeXml(v){return String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");}
function unescapeXml(v){return String(v??"").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,"&");}
const crcTable=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);t[n]=c>>>0;}return t;})();
function crc32(b){let c=0xFFFFFFFF;for(const x of b)c=crcTable[(c^x)&255]^(c>>>8);return (c^0xFFFFFFFF)>>>0;}
function zip(entries){
 const local=[],central=[];let offset=0;const names=Object.keys(entries);
 for(const name of names){
  const filename=Buffer.from(name,"utf8"),data=Buffer.isBuffer(entries[name])?entries[name]:Buffer.from(String(entries[name]),"utf8"),crc=crc32(data);
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(0x0800,6);h.writeUInt16LE(0,8);h.writeUInt16LE(0,10);h.writeUInt16LE(0x21,12);h.writeUInt32LE(crc,14);h.writeUInt32LE(data.length,18);h.writeUInt32LE(data.length,22);h.writeUInt16LE(filename.length,26);h.writeUInt16LE(0,28);
  local.push(h,filename,data);
  const d=Buffer.alloc(46);d.writeUInt32LE(0x02014b50,0);d.writeUInt16LE(20,4);d.writeUInt16LE(20,6);d.writeUInt16LE(0x0800,8);d.writeUInt16LE(0,10);d.writeUInt16LE(0,12);d.writeUInt16LE(0x21,14);d.writeUInt32LE(crc,16);d.writeUInt32LE(data.length,20);d.writeUInt32LE(data.length,24);d.writeUInt16LE(filename.length,28);d.writeUInt16LE(0,30);d.writeUInt16LE(0,32);d.writeUInt16LE(0,34);d.writeUInt16LE(0,36);d.writeUInt32LE(0,38);d.writeUInt32LE(offset,42);
  central.push(d,filename);offset+=h.length+filename.length+data.length;
 }
 const size=central.reduce((n,x)=>n+x.length,0),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(names.length,8);end.writeUInt16LE(names.length,10);end.writeUInt32LE(size,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,...central,end]);
}
function unzip(input){
 const b=Buffer.isBuffer(input)?input:Buffer.from(input);let e=-1;
 for(let i=b.length-22;i>=Math.max(0,b.length-65558);i--){if(b.readUInt32LE(i)===0x06054b50){e=i;break;}}
 if(e<0)throw new Error("Invalid ZIP: end directory not found.");
 const count=b.readUInt16LE(e+10);let p=b.readUInt32LE(e+16);const out={};
 for(let i=0;i<count;i++){
  if(b.readUInt32LE(p)!==0x02014b50)throw new Error("Invalid ZIP central directory.");
  const method=b.readUInt16LE(p+10),len=b.readUInt32LE(p+20),nl=b.readUInt16LE(p+28),el=b.readUInt16LE(p+30),cl=b.readUInt16LE(p+32),off=b.readUInt32LE(p+42),name=b.subarray(p+46,p+46+nl).toString("utf8"),ln=b.readUInt16LE(off+26),le=b.readUInt16LE(off+28),start=off+30+ln+le,raw=b.subarray(start,start+len);
  if(method===0)out[name]=Buffer.from(raw);else if(method===8)out[name]=zlib.inflateRawSync(raw);else throw new Error("Unsupported ZIP compression method "+method);
  p+=46+nl+el+cl;
 }
 return out;
}
function makeDocx(title,content){
 const ps=[];if(title)ps.push('<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">'+escapeXml(title)+'</w:t></w:r></w:p>');
 String(content).replace(/\r\n?/g,"\n").split("\n").forEach(line=>ps.push('<w:p><w:r><w:t xml:space="preserve">'+escapeXml(line)+'</w:t></w:r></w:p>'));
 const doc='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+ps.join("")+'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>';
 return zip({
  "[Content_Types].xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  "_rels/.rels":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  "word/_rels/document.xml.rels":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
  "word/document.xml":doc,
  "word/styles.xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style></w:styles>'
 });
}
function colName(n){let out="";n++;while(n){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);}return out;}
function makeXlsx(sheets){
 const overrides=sheets.map((x,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("");
 const refs=sheets.map((x,i)=>'<sheet name="'+escapeXml(x.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join("");
 const rels=sheets.map((x,i)=>'<Relationship Id="rId'+(i+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join("");
 const files={
  "[Content_Types].xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+overrides+'</Types>',
  "_rels/.rels":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  "xl/workbook.xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+refs+'</sheets></workbook>',
  "xl/_rels/workbook.xml.rels":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+rels+'</Relationships>'
 };
 sheets.forEach((s,i)=>{
  const rows=[s.headers,...s.rows],data=rows.map((row,r)=>'<row r="'+(r+1)+'">'+row.map((v,c)=>{
   if(v===null||v===undefined||v==="")return "";const ref=colName(c)+(r+1);
   if(typeof v==="number"&&Number.isFinite(v))return '<c r="'+ref+'" t="n"><v>'+v+'</v></c>';
   if(typeof v==="boolean")return '<c r="'+ref+'" t="b"><v>'+(v?1:0)+'</v></c>';
   return '<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+escapeXml(v)+'</t></is></c>';
  }).join("")+(s.formulas||[]).filter(f=>Number(String(f.cell).match(/[0-9]+$/)?.[0])===r+1).map(f=>'<c r="'+f.cell+'"><f>'+escapeXml(String(f.formula).replace(/^=/,""))+'</f></c>').join("")+'</row>').join("");
  files["xl/worksheets/sheet"+(i+1)+".xml"]='<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">'+(s.freezeHeader?'<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>':"")+'</sheetView></sheetViews><sheetData>'+data+'</sheetData>'+(s.autoFilter&&rows.length>1?'<autoFilter ref="A1:'+colName(Math.max(0,s.headers.length-1))+rows.length+'"/>':"")+'</worksheet>';
 });
 return zip(files);
}
function readDocx(buffer){
 const files=unzip(buffer),xml=files["word/document.xml"]&&files["word/document.xml"].toString("utf8");if(!xml)throw new Error("DOCX missing word/document.xml.");
 return Array.from(xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g),m=>Array.from(m[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g),t=>unescapeXml(t[1])).join("")).join("\n");
}
function readXlsx(buffer){
 const files=unzip(buffer),wb=files["xl/workbook.xml"]&&files["xl/workbook.xml"].toString("utf8");if(!wb)throw new Error("XLSX missing xl/workbook.xml.");
 const rel=files["xl/_rels/workbook.xml.rels"]?files["xl/_rels/workbook.xml.rels"].toString("utf8"):"",sharedXml=files["xl/sharedStrings.xml"]?files["xl/sharedStrings.xml"].toString("utf8"):"";
 const shared=Array.from(sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g),m=>Array.from(m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g),t=>unescapeXml(t[1])).join(""));
 const map={};for(const m of rel.matchAll(/<Relationship\b([^>]*)\/?>/g)){const id=m[1].match(/\bId="([^"]+)"/),target=m[1].match(/\bTarget="([^"]+)"/);if(id&&target)map[id[1]]=target[1];}
 const result=[];
 for(const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)){
  const name=unescapeXml((m[1].match(/\bname="([^"]*)"/)||[])[1]||""),rid=(m[1].match(/\br:id="([^"]+)"/)||[])[1],target=map[rid];if(!target)continue;
  const entry="xl/"+target.replace(/^\/?xl\//,"").replace(/^\//,""),xml=files[entry]&&files[entry].toString("utf8");if(!xml)continue;
  const rows=[];
  for(const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
   const row=[];for(const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)){
    const a=cm[1],body=cm[2],ref=a.match(/\br="([A-Z]+)([0-9]+)"/),type=(a.match(/\bt="([^"]+)"/)||[])[1],col=ref?ref[1].split("").reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1:row.length;
    let v="";const formula=(body.match(/<f>([\s\S]*?)<\/f>/)||[])[1];if(formula!==undefined)v="="+unescapeXml(formula);else if(type==="inlineStr")v=Array.from(body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g),t=>unescapeXml(t[1])).join("");else{const raw=(body.match(/<v>([\s\S]*?)<\/v>/)||[])[1]||"";v=type==="s"?(shared[Number(raw)]||""):type==="b"?raw==="1":raw;}
    row[col]=v;
   }rows.push(row.map(v=>v===undefined?"":v));
  }result.push({name,rows});
 }
 return result;
}
module.exports={makeDocx,makeXlsx,readDocx,readXlsx};
