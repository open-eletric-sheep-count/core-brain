// test/memory-off.selftest.mjs — an agent whose row says `memory: false` uses no memory at all (USER, 2026-12-25).
//
// What is pinned:
//   1. every memory op (store, recall, forget, feedback, episode, timeline, dream) is refused, naming the agent;
//   2. `who` still answers and reports `memory: false`;
//   3. the automatic layer is off for it even when the row also says `inject: true`;
//   4. an agent without the key keeps its memory.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "corebrain-memory-off-"));
process.env.CORE_BRAIN_HOME = ROOT;
writeFileSync(
  join(ROOT, "config.json"),
  JSON.stringify({
    agents: [
      { name: "CB_OFF", hasGlobalAccess: true, private: false, inject: true, memory: false },
      { name: "CB_ON", hasGlobalAccess: true, private: false },
    ],
  }),
);

const { createEngine } = await import("../store.ts");
const engine = createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

const refusal = async (request) => {
  try {
    await engine.invoke("CB_OFF", request);
    return null;
  } catch (error) {
    return String(error?.message ?? error);
  }
};

const requests = [
  { op: "store", text: "memory off test" },
  { op: "recall", query: "memory off test" },
  { op: "forget", query: "memory off test" },
  { op: "feedback", id: "x", useful: true },
  { op: "episode", summary: "memory off test" },
  { op: "timeline" },
  { op: "dream" },
];
for (const request of requests) {
  const message = await refusal(request);
  check(`1 ${request.op} is refused`, message !== null && /CB_OFF/.test(message) && /memory/i.test(message), message ?? "it ran");
}

const who = await engine.invoke("CB_OFF", { op: "who" });
check("2 who answers with memory:false", who.memory === false, JSON.stringify(who));

check("3 the automatic layer is off", engine.resolvePolicy("CB_OFF").inject === false, JSON.stringify(engine.resolvePolicy("CB_OFF")));

const stored = await engine.invoke("CB_ON", { op: "store", text: "memory on test" });
check("4 an agent without the key keeps its memory", stored.ok === true, JSON.stringify(stored));

process.exitCode = failures === 0 ? 0 : 1;
