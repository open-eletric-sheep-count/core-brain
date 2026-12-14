#!/usr/bin/env node
// help.selftest.mts — the core_memory help op (house rule, USER 2026-12-13).
//
// The listing carries a SHORT description that points at `core_memory {op:"help"}`; the detail of
// every op lives in a help topic. This suite pins: the description size and pointer, help with no
// topic / per topic / unknown topic, that help needs no session and touches no memory, that no
// rule of the old long description was lost, and that refusals end with the help pointer.
// Drives the REAL plugin through setup(ctx) on a disposable root. Zero dependencies.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const plugin = (await import("../index.ts")).default;

const ROOT = mkdtempSync(join(tmpdir(), "core-brain-help-"));
const CONFIG = join(ROOT, "config.json");
writeFileSync(
  CONFIG,
  `${JSON.stringify({ agents: [{ name: "CBH_ONE", hasGlobalAccess: false, private: true }] }, null, 2)}\n`,
);
process.on("exit", () => rmSync(ROOT, { recursive: true, force: true }));

let tool = null;
const agentBySession = new Map([["ses_help_1", "CBH_ONE"]]);
await plugin.setup({
  options: { home: ROOT, configPath: CONFIG },
  tool: {
    async transform(callback) {
      callback({ add(added) { if (added.name === "core_memory") tool = added; } });
      return { dispose() {} };
    },
  },
  session: {
    async hook() { return { dispose() {} }; },
    async get(input) {
      const agent = agentBySession.get(input && input.sessionID);
      return agent ? { agent } : null;
    },
  },
});

let pass = 0;
let fail = 0;
const line = (ok, text) => {
  const n = pass + fail + 1;
  if (ok) { pass += 1; console.log(`PASS ${n} ${text}`); }
  else { fail += 1; console.log(`FAIL ${n} ${text}`); }
};
const flat = (text) => String(text ?? "").replace(/\s+/g, " ");
const call = async (input, sessionID = "ses_help_1") => (await tool.execute(input, { sessionID })).content;
const POINTER = /— core_memory \{op:"help"(, topic:"[a-z]+")?\}$/;

line(tool !== null, "setup registered core_memory");
const description = String(tool?.description ?? "");
line(description.length < 200, `description is short (${description.length} < 200)`);
line(description.endsWith('Run core_memory {op:"help"} for details.'), "description ends pointing at help");
line(/memoryMaxChars/.test(description), "description keeps the one rule that shapes what fits (memoryMaxChars)");
line(tool?.options?.codemode === false, "core_memory stays first-class (codemode: false)");
line(tool?.input?.properties?.op?.enum?.includes("help"), "the op enum offers help");
line(typeof tool?.input?.properties?.topic === "object", "the schema has a topic field");
const longParams = Object.entries(tool?.input?.properties ?? {})
  .filter(([, spec]) => String(spec.description ?? "").length > 80).map(([name]) => name);
line(longParams.length === 0, `every parameter description is short (<= 80 chars)${longParams.length ? `: ${longParams}` : ""}`);
console.log(`INFO description ${description.length} chars, schema ${JSON.stringify(tool?.input ?? {}).length} chars`);

// Help with no topic: the usage, every op on one line, the topic list, under 25 lines.
const usage = await call({ op: "help" });
const OPS = ["who", "store", "recall", "forget", "feedback", "episode", "timeline", "dream", "admin"];
line(OPS.every((op) => new RegExp(`^  ${op} `, "m").test(usage)) && /^Topics:/m.test(usage), "help lists every op and the topics");
line(usage.split("\n").length < 25, `help usage is under 25 lines (${usage.split("\n").length})`);
line((await call({ op: "help" }, undefined)) === usage, "help answers with no session (it reads and writes nothing)");

// Every topic answers its own text, and an unknown topic answers the usage + the note.
for (const topic of [...OPS, "identity", "spaces"]) {
  const body = await call({ op: "help", topic });
  line(body !== usage && body.length > 40, `help topic ${topic} has its own detail`);
}
const unknown = await call({ op: "help", topic: "nope" });
line(unknown === `${usage}\n\n(no topic called "nope")`, "an unknown topic answers the usage + (no topic called ...)");

// No rule lost: each key phrase of the OLD long description (and its parameter descriptions) is
// now in the help topic that owns it.
const KEPT = {
  who: ["private, hasGlobalAccess, dataDir"],
  store: [
    "'global' only when this agent has global access",
    "writing into another agent's space is always refused",
    "`memoryMaxChars` in the config (650 by default)",
    "refuses past it, naming the number; summarise and send again",
    "keep the limit in mind as the config sets it, never as a number you remember",
    "optional metadata stored verbatim with the record",
  ],
  recall: [
    "its own space always, the global space when it has global access, another agent's space only while that agent is public",
    "hybrid BM25 + vector search fused by RRF",
    "report which spaces were scanned and the ranking mode used",
    "reranker is OFF by default and is switched on with CORE_BRAIN_RERANKER=ms-marco (or by injecting a reranker)",
    "Omit to list the most recently updated records",
    "maximum number of results (default 5)",
    "Omitted = every space this agent is allowed to read",
  ],
  forget: [
    "retire a record without deleting it (by 'id' or by 'query')",
    "cosine to this text is at/above the match threshold",
    "'self' (default) or 'global' (requires global access)",
  ],
  feedback: ["which feeds the ranking tie-break", "true = useful, false = not useful"],
  episode: [
    "Append one dated episodic record (`summary`) to this agent's own space, or to the shared global space when it has global access, with the owner taken from the session",
    "'agent:<name>' is not accepted",
  ],
  timeline: [
    "over the same spaces recall may read, most-recent-first when no `query` is given and ranked by meaning by the same hybrid search when one is",
    "keep episodes at/after, at/before",
  ],
  dream: [
    "With no payload, list the episodes never dreamed (no `dreamedAt`)",
    "run the dream pass (episodes become memories)",
    "is REINFORCED, never duplicated — the original stays and gains this dream",
    "must stay true tomorrow",
    "bypass the daily limit (deliberate manual run only; the scheduled path never sets it)",
  ],
  admin: [
    "'dreams' (the passes, newest first)",
    "'dream-memories' (the pairs the dream joined, waiting for a verdict)",
    "'dream-memory' (settle one row)",
    "{ survivorId, mergedText, mergedMemoryId? } for the whole group, or either with { skipped: true }",
    "it is engine-only",
  ],
  identity: ["taken from the running session — it is NOT an input field and cannot be supplied or impersonated"],
  spaces: ["Per-agent isolated namespaces plus an optional shared global space"],
};
for (const [topic, phrases] of Object.entries(KEPT)) {
  const body = flat(await call({ op: "help", topic })).toLowerCase();
  const lost = phrases.filter((phrase) => !body.includes(flat(phrase).toLowerCase()));
  line(lost.length === 0, `help ${topic} keeps every rule of the old description${lost.length ? ` — lost: ${lost.join(" | ")}` : ""}`);
}

// Refusals explain themselves AND end with the pointer at the topic that documents the rule.
const REFUSALS = [
  [{ op: "add" }, null],
  [{ op: "store" }, "store"],
  [{ op: "forget" }, "forget"],
  [{ op: "forget", id: "x", target: "agent:X" }, "forget"],
  [{ op: "feedback" }, "feedback"],
  [{ op: "feedback", id: "x" }, "feedback"],
  [{ op: "episode" }, "episode"],
  [{ op: "episode", summary: "s", target: "agent:X" }, "episode"],
  [{ op: "dream", memories: [{ text: "" }] }, "dream"],
  [{ op: "admin", action: "purge" }, "admin"],
  [{ op: "store", text: "x", target: "global" }, "store"],
  [{ op: "store", text: "y".repeat(700) }, "store"],
];
for (const [input, topic] of REFUSALS) {
  const out = await call(input);
  const pointer = topic ? `— core_memory {op:"help", topic:"${topic}"}` : `— core_memory {op:"help"}`;
  line(out.startsWith("ERROR: ") && POINTER.test(out) && out.endsWith(pointer), `${JSON.stringify(input).slice(0, 60)} → refusal ends with ${pointer}`);
}
const ceiling = await call({ op: "store", text: "y".repeat(700) });
line(/the limit is 650/.test(ceiling) && /cut at least 50/.test(ceiling), "the ceiling refusal still names the limit and the cut");

console.log("");
console.log(`${pass}/${pass + fail} lines PASS`);
process.exit(fail === 0 ? 0 : 1);
