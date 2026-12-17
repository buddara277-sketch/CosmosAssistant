import fs from "node:fs";
import { execFileSync } from "node:child_process";

const manifestPath = new URL("../package.json", import.meta.url);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const packages = Object.entries(manifest.dependencies ?? {});

function npmView(spec) {
  const cli = process.env.npm_execpath;
  if (!cli) throw new Error("Запустите проверку через npm run supply-chain:preflight.");
  return JSON.parse(execFileSync(process.execPath, [cli, "view", spec, "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000,
    windowsHide: true
  }));
}

let failed = false;
for (const [name, version] of packages) {
  try {
    const metadata = npmView(name + "@" + version);
    const latest = npmView(name + "@latest");
    console.log("\\n" + name + "@" + version);
    console.log(" registry version: " + metadata.version);
    console.log(" latest: " + latest.version);
    console.log(" license: " + (metadata.license || "unknown"));
    console.log(" publisher: " + (metadata._npmUser?.name || "not exposed"));
    console.log(" provenance: verify after script-disabled install with npm audit signatures");
    if (metadata.version !== version) {
      console.error(" FAIL: version mismatch");
      failed = true;
    }
  } catch (error) {
    console.error("\\n" + name + "@" + version + " FAIL: " + error.message);
    failed = true;
  }
}
console.log("\\nNo lockfile was created. This check is read-only.");
if (failed) process.exitCode = 1;
else console.log("Registry metadata preflight: PASS; provenance approval is still required.");
