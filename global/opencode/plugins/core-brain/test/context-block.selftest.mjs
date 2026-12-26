#!/usr/bin/env node
// test/context-block.selftest.mjs — executable contract for the automatic memory block: one turn
// recalls once and every model step carries the same block; a targeted question brings its subject
// and a nonsense one brings fewer records. Observed through the block itself, `event.system`.
//
// Drives the plugin exactly like test/hooks.selftest.mjs: a captured fake context,
// setup(ctx), and the plugin's own core_memory tool to seed the store.
//
// Run:  node --experimental-strip-types test/context-block.selftest.mjs
// (check.sh runs it with the same feature-detected flag as the other suites).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CORE_BRAIN_STORE = process.env.CORE_BRAIN_STORE ?? "json";
process.env.CORE_BRAIN_EMBEDDER = process.env.CORE_BRAIN_EMBEDDER ?? "fixture";

let plugin;
try {
  plugin = (await import("../index.ts")).default;
} catch (error) {
  console.error("COREBRAIN_CONTEXT_BLOCK: cannot import '../index.ts'.");
  console.error(String((error && error.message) || error));
  process.exit(2);
}
if (!plugin || typeof plugin.setup !== "function") {
  console.error("COREBRAIN_CONTEXT_BLOCK: '../index.ts' has no default { setup } export.");
  process.exit(2);
}

const ROOT = mkdtempSync(join(tmpdir(), "core-brain-context-block-"));
const CONFIG = join(ROOT, "config.json");
const NONCE = Date.now().toString(36);
// The plugin writes `logs/timing.log` under the data root it resolves from the environment; pointing
// it at the temp root keeps the USER's real log untouched (rule 21).
process.env.CORE_BRAIN_HOME = ROOT;
const mark = (tag) => `cb-injection-${NONCE}-${tag}`;

/** The opt-in for injection lives in the agent row. */
function writeConfig() {
  writeFileSync(
    CONFIG,
    `${JSON.stringify(
      {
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
writeConfig();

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
    `COREBRAIN_CONTEXT_BLOCK: setup(ctx) threw: ${String((error && error.message) || error)}`,
  );
  process.exit(2);
}
if (!tool || typeof tool.execute !== "function") {
  console.error("COREBRAIN_CONTEXT_BLOCK: setup(ctx) did not register the core_memory tool.");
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

/** The records a context event carried: the block's `- ` lines, none when nothing was injected. */
function blockLines(event) {
  const text = event.system.length > 0 ? event.system[0].text : "";
  return text.split("\n").filter((line) => line.startsWith("- "));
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
// CB1 — one user turn, many model steps (2026-12-10). The host fires `context` once per step and
// rebuilds `system[]` every time; every step must carry the same block, with no record twice.
// ---------------------------------------------------------------------------
await scenario("CB1", "a multi-step turn carries the same block on every step", async () => {
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: "commit the pnpm lockfile with every dependency change" });
  await runPrompt(s, "how do we handle the pnpm lockfile?");
  const steps = [];
  for (let step = 0; step < 3; step += 1) steps.push(await runContext(s));
  for (const event of steps) {
    assert(event.system.length === 1, `every step must carry the block, got ${event.system.length}`);
    assert(event.system[0].text === steps[0].system[0].text, "every step must carry the SAME block");
  }
  const lines = blockLines(steps[0]);
  assert(new Set(lines).size === lines.length, `a record was injected twice in one turn: ${lines.join(" | ")}`);
});

// ---------------------------------------------------------------------------
// CB2 — relevance. A targeted query puts the record about that subject in the block; a nonsense
// query does not pretend: only records BOTH legs agreed on enter, so it carries fewer.
// ---------------------------------------------------------------------------
await scenario("CB2", "a targeted query injects its subject; a nonsense query injects fewer", async () => {
  const s = session("CBA_LOG");
  await callTool(s, { op: "store", text: "the voice pipeline always resamples audio to 16 kHz" });
  await callTool(s, { op: "store", text: "the coffee machine is on the second floor" });
  await callTool(s, { op: "store", text: "same thing" });
  await openSession(s);
  await runPrompt(s, "voice pipeline resamples audio");
  const targeted = await runContext(s);
  assert(targeted.system[0].text.includes("16 kHz"), "the block must carry the targeted record");

  const nonsense = session("CBA_LOG");
  await openSession(nonsense);
  await runPrompt(nonsense, "qzxv wkjh plorf");
  const missed = await runContext(nonsense);
  assert(
    blockLines(missed).length < blockLines(targeted).length,
    `nonsense must inject fewer records (targeted ${blockLines(targeted).length}, nonsense ${blockLines(missed).length})`,
  );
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
