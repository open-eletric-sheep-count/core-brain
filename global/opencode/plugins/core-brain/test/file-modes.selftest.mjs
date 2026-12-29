// test/file-modes.selftest.mjs — the memory store is private to its user, whatever the umask.
// Audit 2026-12-27 (hardening): memory.db (private namespaces included) and its folder followed the umask
// (0644/0775 here), so other accounts that could reach the folder could read every memory.

import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

process.umask(0o002);
const ROOT = mkdtempSync(join(tmpdir(), "corebrain-modes-"));
process.env.CORE_BRAIN_HOME = join(ROOT, "store");
process.env.CORE_BRAIN_STORE = "sqlite";
mkdirSync(process.env.CORE_BRAIN_HOME);

const { createEngine } = await import("../store.ts");
const engine = createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};
const mode = (path) => (statSync(path).mode & 0o777).toString(8);

await engine.invoke("CB_ALPHA", { op: "store", text: "the garage code is private", scope: "private" });
const store = process.env.CORE_BRAIN_HOME;
check("the data folder is 700", mode(store) === "700", mode(store));
check("memory.db is 600", mode(join(store, "memory.db")) === "600", mode(join(store, "memory.db")));
for (const side of ["memory.db-wal", "memory.db-shm"]) {
  let sideMode = "absent";
  try { sideMode = mode(join(store, side)); } catch { /* SQLite may not have made it */ }
  check(`${side} is 600 or absent`, sideMode === "600" || sideMode === "absent", sideMode);
}
const exported = join(store, "export.json");
await engine.invoke("core-brain-admin", { op: "admin", action: "export", args: { file: exported } }).catch(() => null);
let exportMode = "absent";
try { exportMode = mode(exported); } catch { /* the export op may be named differently */ }
check("an export is 600", exportMode === "600", exportMode);

rmSync(ROOT, { recursive: true, force: true });
console.log(failures === 0 ? "RESULT PASS" : `RESULT FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
