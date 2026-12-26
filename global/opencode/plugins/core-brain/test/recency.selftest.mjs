// test/recency.selftest.mjs — an old memory needs more than a close word to win (USER, 2026-12-25).
//
// The USER's rule: a word in the message can pull a memory that seems to fit, but it only fits when
// the memory is recent. So a query recall halves a memory's weight every `memoryHalfLifeDays`
// (default 30) since its `updatedAt`, and a memory marked useful is current again.
//
// What is pinned:
//   1. with the discount off, the closer match wins; with it on, the old one loses to a fresh one;
//   2. a recall hit carries `updatedAt`;
//   3. `feedback useful` moves `updatedAt` to now, and the memory wins again; `useless` does not;
//   4. `admin dedupe` keeps the survivor's own `updatedAt`.

import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";
import { storeLegacyTwin } from "./fixtures/legacy-twin.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "corebrain-recency-"));
process.env.CORE_BRAIN_HOME = ROOT;
const CONFIG = join(ROOT, "config.json");
const writeConfig = (extra) =>
  writeFileSync(
    CONFIG,
    JSON.stringify({ agents: [{ name: "CB_ALPHA", hasGlobalAccess: true, private: false }], ...extra }),
  );
writeConfig({});

const { createEngine } = await import("../store.ts");
const engine = createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

const policy = await engine.invoke("CB_ALPHA", { op: "who" });
if (policy.dataDir !== ROOT) {
  console.error(`COREBRAIN_RECENCY: refusing to run against ${policy.dataDir} (expected ${ROOT})`);
  process.exit(2);
}

const MEMORIES = join(ROOT, "agents", "CB_ALPHA", "memories.json");
const records = () => JSON.parse(readFileSync(MEMORIES, "utf8"));
const setUpdatedAt = (id, iso) => {
  const all = records();
  all.find((record) => record.id === id).updatedAt = iso;
  writeFileSync(MEMORIES, JSON.stringify(all, null, 2));
};
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

const QUERY = "nightly backup to the external drive";
const recallIds = async () =>
  (await engine.invoke("CB_ALPHA", { op: "recall", query: QUERY, limit: 2, countRetrievals: false })).results;

const close = await engine.invoke("CB_ALPHA", { op: "store", text: "The nightly backup goes to the external drive." });
const loose = await engine.invoke("CB_ALPHA", { op: "store", text: "The backup runs every night." });
setUpdatedAt(close.id, daysAgo(90));

writeConfig({ memoryHalfLifeDays: 0 });
const off = await recallIds();
check("discount off: the closer match wins", off[0]?.id === close.id, JSON.stringify(off.map((hit) => hit.id)));

writeConfig({});
const on = await recallIds();
check("discount on (default 30 days): the 90-day-old match loses", on[0]?.id === loose.id,
  JSON.stringify(on.map((hit) => hit.id)));
check("a hit carries updatedAt", typeof on[0]?.updatedAt === "string", JSON.stringify(on[0]));

await engine.invoke("CB_ALPHA", { op: "feedback", id: close.id, useful: false });
check("useless leaves the date alone",
  records().find((record) => record.id === close.id).updatedAt.slice(0, 10) === daysAgo(90).slice(0, 10),
  records().find((record) => record.id === close.id).updatedAt);

const before = Date.now();
await engine.invoke("CB_ALPHA", { op: "feedback", id: close.id, useful: true });
check("useful moves the date to now",
  Date.parse(records().find((record) => record.id === close.id).updatedAt) >= before,
  records().find((record) => record.id === close.id).updatedAt);
const refreshed = await recallIds();
check("once useful, the closer match wins again", refreshed[0]?.id === close.id,
  JSON.stringify(refreshed.map((hit) => hit.id)));

const OLD_DATE = daysAgo(45);
setUpdatedAt(loose.id, OLD_DATE);
await storeLegacyTwin(engine, "CB_ALPHA", MEMORIES, "The backup runs every night.");
await engine.invoke("CB_ALPHA", { op: "admin", action: "dedupe", args: { apply: true, mode: "text" } });
const survivor = records().find(
  (record) => typeof record.retiredAt !== "string" && record.text === "The backup runs every night.",
);
check("dedupe keeps the survivor's own date, not today",
  survivor?.id === loose.id && survivor?.updatedAt === OLD_DATE, JSON.stringify(survivor));

if (failures > 0) {
  console.log(`recency: ${failures} FAILED`);
  process.exit(1);
}
console.log("recency: all PASS");
