"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");

function extractAsyncFunction(name) {
  const signature = "async function " + name + "(";
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, "Missing " + name);
  const open = source.indexOf("{", start);
  let depth = 0, quote = null, escaped = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === "\\\\") { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch.charCodeAt(0) === 96) { quote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("Unclosed function " + name);
}

test("edgeTargets awaits the asynchronous Puppeteer context.pages() result", async () => {
  const code = extractAsyncFunction("edgeTargets");
  assert.match(code, /const pages = await context\\.pages\\(\\)/);
  let pageEnumerationCompleted = false;
  const page = {
    url: () => "https://example.com/",
    title: async () => "Example",
    on: () => {}
  };
  const context = {
    getPuppeteerContext: async () => ({
      pages: async () => {
        await Promise.resolve();
        pageEnumerationCompleted = true;
        return [page];
      }
    }),
    puppeteerPageId: () => "page-1",
    puppeteerPageById: new Map(),
    activeBrowserTargetId: null,
    setTimeout,
    Promise,
    addDiagnosticLog: () => {},
    getErrorCauseChain: error => ({ nativeCode: null, chain: [{ message: error.message }] })
  };
  const fn = vm.runInNewContext("(" + code + ")", context);
  const result = await fn();
  assert.equal(pageEnumerationCompleted, true);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "page-1");
  assert.equal(result[0].title, "Example");
  assert.equal(result[0].url, "https://example.com/");
});

test("edgeTargets does not iterate a Promise or report a false connection failure", () => {
  const code = extractAsyncFunction("edgeTargets");
  assert.doesNotMatch(code, /const pages = context\\.pages\\(\\)/);
  assert.match(code, /const pages = await context\\.pages\\(\\)/);
});
