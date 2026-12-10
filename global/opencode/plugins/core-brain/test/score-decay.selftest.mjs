// test/score-decay.selftest.mjs — which memories lose the nightly point (USER, 2026-12-10).
//
// `scoreDecay` in config.json picks the spaces the nightly decay reaches:
//   - `global`  (boolean, default true): the shared space decays or not;
//   - `include` (agent names): ONLY these agents decay;
//   - `exclude` (agent names): every agent decays EXCEPT these;
//   - both lists filled is an invalid configuration — the engine refuses to start;
//   - no key at all keeps the old behaviour: every space decays.
//
// SQLite path (the production one, where the decay lives): CORE_BRAIN_STORE is deleted.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "corebrain-decay-"));
const CONFIG = join(ROOT, "config.json");
process.env.CORE_BRAIN_HOME = ROOT;
delete process.env.CORE_BRAIN_STORE; // force SQLite

const AGENTS = ["CB_ALPHA", "CB_BETA", "CB_GAMMA"].map((name) => ({
  name,
  hasGlobalAccess: true,
  private: false,
}));
const writeConfig = (scoreDecay) =>
  writeFileSync(CONFIG, JSON.stringify({ agents: AGENTS, ...(scoreDecay ? { scoreDecay } : {}) }));
writeConfig(undefined);

const { createEngine, readScoreDecay } = await import("../store.ts");
const { decayScores } = await import("../engine/persistence.ts");
const embedder = createFixtureEmbedder({ dir: FIXTURE_DIR });
const engine = createEngine({ embedder, configPath: CONFIG });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

// One memory per space: global, CB_ALPHA, CB_BETA, CB_GAMMA.
await engine.invoke("CB_ALPHA", { op: "store", text: "decay probe global", target: "global" });
for (const { name } of AGENTS) await engine.invoke(name, { op: "store", text: `decay probe ${name}` });

const scores = () => {
  const db = new DatabaseSync(join(ROOT, "memory.db"), { readOnly: true });
  const rows = db.prepare("SELECT namespace, score FROM memories WHERE retired_at IS NULL").all();
  db.close();
  return Object.fromEntries(rows.map((row) => [row.namespace, Number(row.score)]));
};

/** Runs one nightly decay with the scope the config gives, and returns who lost a point. */
const decayedWith = (scoreDecay) => {
  writeConfig(scoreDecay);
  const before = scores();
  decayScores(ROOT, 1, readScoreDecay(CONFIG));
  const after = scores();
  return Object.keys(before)
    .filter((ns) => after[ns] === before[ns] - 1)
    .sort();
};

const all = ["agent:CB_ALPHA", "agent:CB_BETA", "agent:CB_GAMMA", "global"];

check("no scoreDecay key: every space decays", JSON.stringify(decayedWith(undefined)) === JSON.stringify(all),
  JSON.stringify(decayedWith(undefined)));

let got = decayedWith({ global: true, include: ["CB_ALPHA"] });
check("include [CB_ALPHA] + global: only CB_ALPHA and global decay",
  JSON.stringify(got) === JSON.stringify(["agent:CB_ALPHA", "global"]), JSON.stringify(got));

got = decayedWith({ exclude: ["CB_ALPHA"] });
check("exclude [CB_ALPHA]: every other agent and global decay",
  JSON.stringify(got) === JSON.stringify(["agent:CB_BETA", "agent:CB_GAMMA", "global"]), JSON.stringify(got));

got = decayedWith({ global: false });
check("global false: every agent decays, global does not",
  JSON.stringify(got) === JSON.stringify(["agent:CB_ALPHA", "agent:CB_BETA", "agent:CB_GAMMA"]), JSON.stringify(got));

got = decayedWith({ global: false, include: ["CB_BETA"] });
check("global false + include [CB_BETA]: only CB_BETA decays",
  JSON.stringify(got) === JSON.stringify(["agent:CB_BETA"]), JSON.stringify(got));

writeConfig({ include: ["CB_ALPHA"], exclude: ["CB_BETA"] });
let refused = null;
try {
  createEngine({ embedder, configPath: CONFIG });
} catch (error) {
  refused = error;
}
check("include AND exclude filled: the engine refuses the configuration",
  refused !== null && refused.code === "INVALID_CONFIGURATION" && /scoreDecay/.test(refused.message),
  String(refused && refused.message));

console.log(failures === 0 ? "score-decay: ALL PASS" : `score-decay: ${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
