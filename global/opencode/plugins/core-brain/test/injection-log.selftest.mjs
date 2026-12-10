#!/usr/bin/env node
// test/injection-log.selftest.mjs — executable contract for the INJECTION LOG
// (USER, 2026-12-03): a switch that records what the automatic layer carries and
// what it skips, so the USER can see memory injection working while he works on
// the memory layer.
//
// The switch is OFF by default. `injectionLog` in config.json turns it on; the
// `CORE_BRAIN_INJECTION_LOG` environment variable overrides the file, because an
// install rewrites config.json from the model.
//
// Drives the plugin exactly like test/hooks.selftest.mjs: a captured fake context,
// setup(ctx), and the plugin's own core_memory tool to seed the store.
//
// Run:  node --experimental-strip-types test/injection-log.selftest.mjs
// (check.sh runs it with the same feature-detected flag as the other suites).

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CORE_BRAIN_STORE = process.env.CORE_BRAIN_STORE ?? "json";
process.env.CORE_BRAIN_EMBEDDER = process.env.CORE_BRAIN_EMBEDDER ?? "fixture";

let plugin;
try {
  plugin = (await import("../index.ts")).default;
} catch (error) {
  console.error("COREBRAIN_INJECTION_LOG: cannot import '../index.ts'.");
  console.error(String((error && error.message) || error));
  process.exit(2);
}
if (!plugin || typeof plugin.setup !== "function") {
  console.error("COREBRAIN_INJECTION_LOG: '../index.ts' has no default { setup } export.");
  process.exit(2);
}

const ROOT = mkdtempSync(join(tmpdir(), "core-brain-injection-log-"));
const CONFIG = join(ROOT, "config.json");
const LOG = join(ROOT, "logs", "injection.log");
const NONCE = Date.now().toString(36);
// The log is written under the data root the plugin resolves from the environment, exactly like
// `logs/timing.log`; pointing it at the temp root keeps the USER's real log untouched (rule 21).
process.env.CORE_BRAIN_HOME = ROOT;
const mark = (tag) => `cb-injection-${NONCE}-${tag}`;

/** The opt-in for injection lives in the agent row; the log switch is a top-level key. */
function writeConfig(injectionLog) {
  writeFileSync(
    CONFIG,
    `${JSON.stringify(
      {
        injectionLog,
        agents: [
          { name: "CBA_LOG", hasGlobalAccess: true, private: false, inject: true },
          { name: "CBA_QUIET", hasGlobalAccess: true, private: false },
        ],
      },
      null,
      2,
    )}\n`,
  );
}
writeConfig(false);
delete process.env.CORE_BRAIN_INJECTION_LOG;

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    rmSync(ROOT, { recursive: true, force: true });
  } catch {
    // advisory — cleanup must never change the verdict
  }
}
process.on("exit", cleanup);

const hooks = new Map();
const agentBySession = new Map();
let tool = null;

const ctx = {
  options: { home: ROOT, configPath: CONFIG },
  tool: {
    async transform(callback) {
      callback({ add: (added) => { tool = added; } });
      return { dispose() {} };
    },
  },
  session: {
    async hook(name, callback) {
      hooks.set(name, callback);
      return { dispose() {} };
    },
    async get(input) {
      const agent = agentBySession.get(input && input.sessionID);
      return agent ? { agent } : null;
    },
  },
};

try {
  await plugin.setup(ctx);
} catch (error) {
  console.error(
    `COREBRAIN_INJECTION_LOG: setup(ctx) threw: ${String((error && error.message) || error)}`,
  );
  process.exit(2);
}
if (!tool || typeof tool.execute !== "function") {
  console.error("COREBRAIN_INJECTION_LOG: setup(ctx) did not register the core_memory tool.");
  process.exit(2);
}

let seq = 0;
function session(agent) {
  const id = `ses_injection_${NONCE}_${++seq}`;
  agentBySession.set(id, agent);
  return id;
}

async function callTool(sessionID, request) {
  const res = await tool.execute(request, { sessionID });
  const content = res && typeof res.content === "string" ? res.content : "";
  if (content.startsWith("ERROR:")) {
    throw new Error(`core_memory ${request.op} failed: ${content}`);
  }
  return JSON.parse(content);
}

function requireHook(name) {
  const callback = hooks.get(name);
  if (typeof callback !== "function") {
    throw new Error(`the "${name}" hook is not registered by setup(ctx)`);
  }
  return callback;
}

async function runContext(sessionID) {
  const event = { sessionID, system: [] };
  await requireHook("context")(event);
  return event;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function readLog() {
  if (!existsSync(LOG)) return "";
  return readFileSync(LOG, "utf8");
}

const ledger = [];
let pass = 0;
let fail = 0;

async function scenario(id, label, fn) {
  try {
    await fn();
    pass += 1;
    ledger.push({ id, status: "PASS", label, detail: "" });
  } catch (error) {
    fail += 1;
    ledger.push({ id, status: "FAIL", label, detail: String((error && error.message) || error) });
  }
}

// ---------------------------------------------------------------------------
// IJ1 — the switch OFF writes nothing, even when a block is injected.
// ---------------------------------------------------------------------------
await scenario("IJ1", "switch OFF: a block is injected and no log file is created", async () => {
  writeConfig(false);
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: mark("off"), meta: { type: "convention" } });
  const event = await runContext(s);
  assert(event.system.length === 1, `expected the block to be injected, got ${event.system.length}`);
  assert(!existsSync(LOG), "switch OFF must not create logs/injection.log");
});

// ---------------------------------------------------------------------------
// IJ2 — the switch ON records the session, the agent, each memory, its scope and kind.
// ---------------------------------------------------------------------------
await scenario("IJ2", "switch ON: header plus one line per memory with scope and kind", async () => {
  writeConfig(true);
  const s = session("CBA_LOG");
  const own = mark("own");
  const shared = mark("shared");
  await callTool(s, { op: "store", text: own, meta: { type: "convention" } });
  await callTool(s, { op: "store", text: shared, target: "global", meta: { type: "preference" } });
  await runContext(s);

  const lines = readLog()
    .split("\n")
    .filter((line) => line.includes(`session=${s} `));
  const header = lines.find((line) => line.includes("inject session="));
  assert(header, `no header for this session in the log: ${readLog()}`);
  const memoryLines = lines.filter((line) => line.includes("memory session="));
  const declared = Number((header.match(/memories=(\d+)/) || [])[1]);
  assert(
    declared === memoryLines.length,
    `the header must count the memory lines (declared ${declared}, written ${memoryLines.length})`,
  );
  assert(memoryLines.length >= 2, `expected the own and the global memory, got ${memoryLines.length}`);
  assert(/scope=global/.test(readLog()), `a global memory must be labelled global: ${readLog()}`);
  assert(/scope=agent/.test(readLog()), `the agent's own memory must be labelled agent: ${readLog()}`);
  assert(/kind=convention/.test(readLog()), `the kind must come from meta.type: ${readLog()}`);
  assert(/kind=preference/.test(readLog()), `the global kind must come from meta.type: ${readLog()}`);
  const log = readLog();
  assert(log.includes(own) && log.includes(shared), `both texts must be named: ${log}`);
  assert(/id=[^ ]+/.test(log), `each memory line must carry its id: ${log}`);
});

// ---------------------------------------------------------------------------
// IJ3 — the switch ON also records the SKIP, so a session that received nothing is visible.
// ---------------------------------------------------------------------------
await scenario("IJ3", "switch ON: an agent that did not opt in is recorded as not-opted-in", async () => {
  writeConfig(true);
  const before = readLog();
  const s = session("CBA_QUIET");
  await callTool(s, { op: "store", text: mark("quiet") });
  const event = await runContext(s);
  assert(event.system.length === 0, "a non opted-in agent must receive nothing");
  const log = readLog();
  assert(log.length > before.length, "the skip must be appended to the log");
  assert(log.includes("note=not-opted-in"), `the skip must be named: ${log}`);
});

// ---------------------------------------------------------------------------
// IJ4 — the environment variable wins over the file, both ways.
// ---------------------------------------------------------------------------
await scenario("IJ4", "CORE_BRAIN_INJECTION_LOG=1 turns the log on over a false config", async () => {
  writeConfig(false);
  process.env.CORE_BRAIN_INJECTION_LOG = "1";
  const before = readLog();
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: mark("env-on") });
  await runContext(s);
  assert(readLog().length > before.length, "the env override must enable the log");
  delete process.env.CORE_BRAIN_INJECTION_LOG;
});

await scenario("IJ5", "CORE_BRAIN_INJECTION_LOG=0 silences a true config", async () => {
  writeConfig(true);
  process.env.CORE_BRAIN_INJECTION_LOG = "0";
  const before = readLog();
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: mark("env-off") });
  await runContext(s);
  assert(readLog() === before, "the env override must silence the log");
  delete process.env.CORE_BRAIN_INJECTION_LOG;
});

/** The log lines of one session, split into headers and memory lines. */
function sessionLines(sessionID) {
  const lines = readLog()
    .split("\n")
    .filter((line) => line.includes(`session=${sessionID} `));
  return {
    headers: lines.filter((line) => line.includes(" inject session=")),
    carries: lines.filter((line) => line.includes(" carry session=")),
    memories: lines.filter((line) => line.includes(" memory session=")),
  };
}

async function runPrompt(sessionID, text) {
  await requireHook("prompt")({ sessionID, prompt: { text } });
}

/** The session's opening turn: its block is the ranking, so a searched turn needs one before it. */
async function openSession(sessionID) {
  await runPrompt(sessionID, "good morning");
  await runContext(sessionID);
}

// ---------------------------------------------------------------------------
// IJ6 — one user turn, many model steps (2026-12-10). The host fires `context` once per step and
// rebuilds `system[]` every time; the turn must be recalled and logged ONCE, and every step must
// still carry the same block (dropping it would hide the memories from steps 2..N).
// ---------------------------------------------------------------------------
await scenario("IJ6", "a multi-step turn injects once and carries the same block", async () => {
  writeConfig(true);
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: "commit the pnpm lockfile with every dependency change" });
  await runPrompt(s, "how do we handle the pnpm lockfile?");
  const steps = [];
  for (let step = 0; step < 3; step += 1) steps.push(await runContext(s));
  for (const event of steps) {
    assert(event.system.length === 1, `every step must carry the block, got ${event.system.length}`);
    assert(event.system[0].text === steps[0].system[0].text, "every step must carry the SAME block");
  }
  const { headers, carries, memories } = sessionLines(s);
  assert(headers.length === 1, `expected 1 injection for the turn, got ${headers.length}: ${headers.join("\n")}`);
  assert(carries.length === 2, `expected 2 carries for steps 2..3, got ${carries.length}`);
  const ids = memories.map((line) => (line.match(/ id=(\S+)/) || [])[1]);
  assert(new Set(ids).size === ids.length, `an id was injected twice in one turn: ${ids.join(",")}`);
});

// ---------------------------------------------------------------------------
// IJ7 — the header names the query, and a session with no prompt yet says it is a cold start.
// ---------------------------------------------------------------------------
await scenario("IJ7", "the header carries the query, or query=none note=cold-start", async () => {
  writeConfig(true);
  const asked = session("CBA_LOG");
  await callTool(asked, { op: "store", text: mark("asked") });
  await openSession(asked);
  await runPrompt(asked, 'how do we "handle"\nthe pnpm lockfile?');
  await runContext(asked);
  const header = sessionLines(asked).headers.at(-1);
  assert(
    header && header.includes(`query="how do we 'handle' the pnpm lockfile?"`),
    `the header must carry the query on one line: ${header}`,
  );
  const cold = session("CBA_LOG");
  await callTool(cold, { op: "store", text: mark("cold") });
  await runContext(cold);
  const [coldHeader] = sessionLines(cold).headers;
  assert(
    coldHeader && coldHeader.includes("query=none") && coldHeader.includes("note=cold-start"),
    `a session without a prompt must be labelled a cold start: ${coldHeader}`,
  );
});

// ---------------------------------------------------------------------------
// IJ8 — relevance. A targeted query puts the record about that subject in the block; a nonsense
// query does not pretend: only records BOTH legs agreed on enter, so it carries fewer.
// ---------------------------------------------------------------------------
await scenario("IJ8", "a targeted query injects its subject; a nonsense query injects fewer", async () => {
  writeConfig(true);
  const s = session("CBA_LOG");
  const target = await callTool(s, { op: "store", text: "the voice pipeline always resamples audio to 16 kHz" });
  await callTool(s, { op: "store", text: "the coffee machine is on the second floor" });
  await callTool(s, { op: "store", text: "same thing" });
  await openSession(s);
  await runPrompt(s, "voice pipeline resamples audio");
  const targeted = await runContext(s);
  const hit = sessionLines(s).memories.some((line) => line.includes(` id=${target.id} `));
  assert(hit, `query "voice pipeline resamples audio" must inject id=${target.id}: ${readLog()}`);
  assert(targeted.system[0].text.includes("16 kHz"), "the block must carry the targeted record");

  const nonsense = session("CBA_LOG");
  await openSession(nonsense);
  await runPrompt(nonsense, "qzxv wkjh plorf");
  await runContext(nonsense);
  const targetedHeader = sessionLines(s).headers.at(-1);
  const nonsenseHeader = sessionLines(nonsense).headers.at(-1);
  const count = (header) => Number((header.match(/memories=(\d+)/) || [])[1]);
  assert(
    count(nonsenseHeader) < count(targetedHeader),
    `nonsense must inject fewer records (targeted ${count(targetedHeader)}, nonsense ${count(nonsenseHeader)})`,
  );
});

// ---------------------------------------------------------------------------
// IJ9 — the opening turn is the ranking, whatever the opening prompt says (USER, 2026-12-10): a new
// session has no context yet, so it gets the strongest global and agent records; the next,
// different prompt is the first one the block is searched by.
// ---------------------------------------------------------------------------
await scenario("IJ9", "the opening turn ignores its prompt; the next prompt is searched", async () => {
  writeConfig(true);
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: "the voice pipeline always resamples audio to 16 kHz" });
  await runPrompt(s, "voice pipeline resamples audio");
  await runContext(s);
  const opening = sessionLines(s).headers.at(-1);
  assert(
    opening.includes("query=none") && opening.includes("note=cold-start"),
    `the opening turn must be the ranking, not a search: ${opening}`,
  );
  await runPrompt(s, "how is audio resampled?");
  await runContext(s);
  const searched = sessionLines(s).headers.at(-1);
  assert(searched.includes(`query="how is audio resampled?"`), `the next prompt must be searched: ${searched}`);
});

// ---------------------------------------------------------------------------
// Report.
// ---------------------------------------------------------------------------
for (const entry of ledger) {
  const detail = entry.detail ? `  -> ${entry.detail}` : "";
  console.log(`${entry.id.padEnd(5)} ${entry.status}  ${entry.label}${detail}`);
}
console.log("");
console.log(`${pass}/${pass + fail} ledgers PASS, exit ${fail === 0 ? 0 : 1}`);
process.exit(fail === 0 ? 0 : 1);
