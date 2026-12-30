// `node scripts/lock-runtime.mjs`: rewrites the runtime's locked list from the version the plugin's
// package.json pins. Run it after changing that version and before publishing; tests/runtime-lock.test.mjs
// (run by prepublishOnly) refuses a list that no longer matches.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME_LOCK_DIR, runtimePackage } from "../installer/runtime.mjs";

const PLUGINS = join(RUNTIME_LOCK_DIR, "..", "..");
const { name, version } = runtimePackage(PLUGINS);
writeFileSync(join(RUNTIME_LOCK_DIR, "package.json"), `${JSON.stringify({ private: true, dependencies: { [name]: version } }, null, 2)}\n`);
rmSync(join(RUNTIME_LOCK_DIR, "package-lock.json"), { force: true });
execFileSync(process.platform === "win32" ? "npm.cmd" : "npm",
  ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact"],
  { cwd: RUNTIME_LOCK_DIR, stdio: "inherit", shell: process.platform === "win32" });
console.log(`locked ${name}@${version} in ${RUNTIME_LOCK_DIR}`);
