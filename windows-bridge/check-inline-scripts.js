"use strict";
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync(require("node:path").join(__dirname, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
if (!scripts.length) throw new Error("В index.html не найден встроенный JavaScript.");
scripts.forEach((match, index) => {
  if (match[1].trim()) new vm.Script(match[1], { filename: "index.html:inline-script-" + (index + 1) });
});
process.stdout.write("Проверено встроенных JavaScript-блоков: " + scripts.length + "\n");
