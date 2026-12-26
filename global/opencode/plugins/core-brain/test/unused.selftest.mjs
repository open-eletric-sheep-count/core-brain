// test/unused.selftest.mjs — a memory nobody used for 180 days leaves (USER, 2026-12-25).
//
// "Used" is what moves `updatedAt`: a change or a `feedback useful`. The sweep rides on `recall`, at
// most once an hour per engine, and archives what it retired. `memoryMaxIdleDays` sets the days
// (default 180); `0` keeps every memory.
//
// This suite runs the SQLITE path (the production one): it deletes CORE_BRAIN_STORE itself.
//
// What is pinned:
//   1. with `memoryMaxIdleDays: 0` nothing is retired;
//   2. with the default, a memory idle for 200 days is retired and leaves the live table;
//   3. a memory idle for 179 days stays, and so does a fresh one.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "corebrain-unused-"));
process.env.CORE_BRAIN_HOME = ROOT;
delete process.env.CORE_BRAIN_STORE;
const writeConfig = (extra) =>
  writeFileSync(
    join(ROOT, "config.json"),
    JSON.stringify({ agents: [{ name: "CB_ALPHA", hasGlobalAccess: true, private: false }], ...extra }),
  );

const { createEngine } = await import("../store.ts");
const newEngine = () => createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const sql = (statement, ...params) => {
  const db = new DatabaseSync(join(ROOT, "memory.db"));
  const rows = db.prepare(statement).all(...params);
  db.close();
  return rows;
};
const liveIds = () =>
  sql("SELECT id FROM memories WHERE retired_at IS NULL").map((row) => row.id);

writeConfig({ memoryMaxIdleDays: 0 });
const seeding = newEngine();
const idle = await seeding.invoke("CB_ALPHA", { op: "store", text: "The old tracker lived on port 8123." });
const almost = await seeding.invoke("CB_ALPHA", { op: "store", text: "The release notes live in the wiki." });
const fresh = await seeding.invoke("CB_ALPHA", { op: "store", text: "The deploy key rotates every month." });
sql("UPDATE memories SET updated_at = ? WHERE id = ?", daysAgo(200), idle.id);
sql("UPDATE memories SET updated_at = ? WHERE id = ?", daysAgo(179), almost.id);

await newEngine().invoke("CB_ALPHA", { op: "recall", query: "tracker port", countRetrievals: false });
check("memoryMaxIdleDays 0 keeps every memory", liveIds().length === 3, JSON.stringify(liveIds()));

writeConfig({});
await newEngine().invoke("CB_ALPHA", { op: "recall", query: "tracker port", countRetrievals: false });
const live = liveIds();
check("a memory idle for 200 days is retired", !live.includes(idle.id), JSON.stringify(live));
check("it leaves the live table for the history",
  sql("SELECT COUNT(*) AS n FROM memories_history WHERE id = ?", idle.id)[0]?.n === 1, "not in the history");
check("a memory idle for 179 days stays", live.includes(almost.id), JSON.stringify(live));
check("a fresh memory stays", live.includes(fresh.id), JSON.stringify(live));

if (failures > 0) {
  console.log(`unused: ${failures} FAILED`);
  process.exit(1);
}
console.log("unused: all PASS");
