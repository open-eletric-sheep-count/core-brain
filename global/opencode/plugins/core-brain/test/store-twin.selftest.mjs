// test/store-twin.selftest.mjs — `store` never writes a second copy of a memory that is already active.
//
// Measured on 2026-12-25: one base held 19,961 active memories and only 2,715 different texts. Every
// compaction stored the same learnings again, because the plugin only compared the new text with
// the agent's 100 most-used memories. The guard now lives in `store` itself, for every client.
//
// What is pinned:
//   1. the same text again (case and spacing aside) returns the existing id, flagged `duplicate`;
//   2. no second record is written;
//   3. the same text in ANOTHER namespace is a different memory;
//   4. a RETIRED twin does not block a new store.

import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "corebrain-store-twin-"));
process.env.CORE_BRAIN_HOME = ROOT;
writeFileSync(
  join(ROOT, "config.json"),
  JSON.stringify({ agents: [{ name: "CB_ALPHA", hasGlobalAccess: true, private: false }] }),
);

const { createEngine } = await import("../store.ts");
const engine = createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

const policy = await engine.invoke("CB_ALPHA", { op: "who" });
if (policy.dataDir !== ROOT) {
  console.error(`COREBRAIN_STORE_TWIN: refusing to run against ${policy.dataDir} (expected ${ROOT})`);
  process.exit(2);
}

const MEMORIES = join(ROOT, "agents", "CB_ALPHA", "memories.json");
const active = () =>
  JSON.parse(readFileSync(MEMORIES, "utf8")).filter((record) => typeof record.retiredAt !== "string");

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

const RULE = "Never commit without the USER's permission.";
const first = await engine.invoke("CB_ALPHA", { op: "store", text: RULE });
const again = await engine.invoke("CB_ALPHA", { op: "store", text: `  ${RULE.toUpperCase()} ` });

check("the twin returns the existing id", again.id === first.id, JSON.stringify({ first, again }));
check("the twin is flagged as a duplicate", again.duplicate === true, JSON.stringify(again));
check("the first store is not flagged", first.duplicate === undefined, JSON.stringify(first));
check("only one record is written", active().length === 1, `active=${active().length}`);

const shared = await engine.invoke("CB_ALPHA", { op: "store", text: RULE, target: "global" });
check("the same text in the global namespace is its own memory",
  shared.id !== first.id && shared.duplicate === undefined, JSON.stringify(shared));

await engine.invoke("CB_ALPHA", { op: "forget", id: first.id });
const reborn = await engine.invoke("CB_ALPHA", { op: "store", text: RULE });
check("a retired twin does not block a new store",
  reborn.id !== first.id && reborn.duplicate === undefined, JSON.stringify(reborn));

if (failures > 0) {
  console.log(`store-twin: ${failures} FAILED`);
  process.exit(1);
}
console.log("store-twin: all PASS");
