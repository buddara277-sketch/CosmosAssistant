import fs from "node:fs";
const lockPath = new URL("../../cosmos-mastra-bridge-integration/package-lock.json", import.meta.url);
if (!fs.existsSync(lockPath)) { console.error("FAIL: integration package-lock.json is absent."); process.exit(1); }
const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
const packages = Object.entries(lock.packages ?? {});
const bad = packages.filter(([p, v]) => p.toLowerCase().includes("easy-day-js") || v?.name === "easy-day-js");
if (bad.length) { console.error("FAIL: easy-day-js found in lockfile."); process.exit(1); }
for (const [name, version] of [["@mastra/core", "1.89.0"], ["@mastra/libsql", "1.34.0"], ["zod", "4.6.7"]]) {
  const entry = packages.find(([p]) => p === "node_modules/" + name)?.[1];
  if (!entry || entry.version !== version) { console.error("FAIL: " + name + " version mismatch."); process.exitCode = 1; }
}
if (!process.exitCode) console.log("PASS: " + packages.length + " package entries checked; forbidden package absent; direct versions match.");
