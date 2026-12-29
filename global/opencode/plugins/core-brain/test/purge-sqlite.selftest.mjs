// test/purge-sqlite.selftest.mjs — admin purge empties the namespace on the SQLite store too.
// Audit 2026-12-27 (hardening): purge only unlinked the JSON files; with SQLite the rows stayed and recall
// still returned them, while the answer said "removed namespace".

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "corebrain-purge-"));
const STORE = join(ROOT, "store");
mkdirSync(STORE);
process.env.CORE_BRAIN_HOME = STORE;
process.env.CORE_BRAIN_STORE = "sqlite";
writeFileSync(join(STORE, "config.json"), JSON.stringify({ agents: [{ name: "CB_ALPHA", hasGlobalAccess: true, private: true }] }));

const { createEngine } = await import("../store.ts");
const engine = createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

await engine.invoke("CB_ALPHA", { op: "store", text: "the boat key hangs behind the door", scope: "private" });
const before = JSON.stringify(await engine.invoke("CB_ALPHA", { op: "recall", query: "boat key" }));
check("the memory is there before the purge", before.includes("boat key"), before);
const purged = await engine.invoke("core-brain-admin", { op: "admin", action: "purge", args: { ns: "agent:CB_ALPHA", force: true } });
check("purge answers ok", purged?.ok === true, JSON.stringify(purged));
const after = JSON.stringify(await engine.invoke("CB_ALPHA", { op: "recall", query: "boat key" }));
check("after the purge, recall finds nothing", !after.includes("boat key"), after);

rmSync(ROOT, { recursive: true, force: true });
console.log(failures === 0 ? "RESULT PASS" : `RESULT FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
