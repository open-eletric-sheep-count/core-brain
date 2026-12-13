// test/agent-model-guard.selftest.mjs — the launch limits per engine.
//
// Run: node --experimental-strip-types test/agent-model-guard.selftest.mjs
//
// Pure rule:
//   1. N children alive vs the limit; the depth chain; alive = busy after idle, or no idle;
//   2. engine lookup is exact (case ignored) and `maxConcurrent` still reads as `maxChildren`;
//   3. a reservation is fulfilled by the child that appears after it, and expires.
// Plugin, against a fake OpenCode service on 127.0.0.1 (HOME is a temp dir: the real ledger is untouched):
//   4. 2 alive on opencode-go -> the 3rd is refused, naming opencode-go and the limit;
//   5. those children finished -> the launch passes;
//   6. three launches at once with nothing listed yet -> the 3rd is refused (reservations);
//   7. the CHILD's engine decides: children alive on SGLang do not count for an opencode-go launch;
//   8. an agent without a model inherits the launching session's engine;
//   9. a subagent launching again passes the depth limit -> refused;
//  10. an engine without an entry is never limited;
//  11. no service -> the launch passes and the log says so;
//  12. a refusal is written to the ledger, and the reader says no child was created (not «the CALL died»);
//  13. with no plugin options, the limits come from the `agentModelGuard` section of core-brain's config.

import fs from "node:fs";
import http from "node:http";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "amg-selftest-"));
process.env.HOME = home;
delete process.env.CORE_BRAIN_HOME;
const serviceFile = path.join(home, "service.json");
process.env.OPENCODE_SERVICE_FILE = serviceFile;

const rules = await import("../launch-rules.ts");
const plugin = (await import("../index.ts")).default;

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

// ── 1. pure rule ──
const two = { maxDepth: 1, maxChildren: 2 };
check("1 alive of 2 passes", rules.judge({ depth: 0, running: 1, limits: two }) === undefined, "refused");
check("2 alive of 2 refuses", rules.judge({ depth: 0, running: 2, limits: two }) === "children", "passed");
check("depth 1 with maxDepth 1 refuses", rules.judge({ depth: 1, running: 0, limits: two }) === "depth", "passed");
const chain = { c: "b", b: "a", x: "y", y: "x" };
const parentOf = async (id) => chain[id];
check("chain c->b->a is depth 2", (await rules.depthOf("c", parentOf)) === 2, "wrong depth");
check("top session is depth 0", (await rules.depthOf("a", parentOf)) === 0, "wrong depth");
check("a cycle stops the walk", (await rules.depthOf("x", parentOf)) === 1, "no stop");
check("no idle = alive", rules.isAlive({ time: { busy: 5 } }), "dead");
check("busy after idle = alive", rules.isAlive({ time: { busy: 9, idle: 5 } }), "dead");
check("idle after busy = finished", !rules.isAlive({ time: { busy: 5, idle: 9 } }), "alive");

// ── 2. lookup ──
const engines = rules.enginesOf({ OpenCode: { maxChildren: 1 }, "opencode-go": { maxDepth: 1, maxConcurrent: 2 }, junk: {} });
check("lookup ignores case", rules.limitsFor(engines, "OPENCODE")?.maxChildren === 1, JSON.stringify(engines));
check("opencode does not catch opencode-go", rules.limitsFor(engines, "opencode-go")?.maxChildren === 2, JSON.stringify(engines));
check("an entry without limits is dropped", !("junk" in engines), JSON.stringify(engines));
check("unknown engine has no limit", rules.limitsFor(engines, "deepseek") === undefined, "limited");

// ── 3. reservations ──
const now = 100_000;
const pending = [{ engine: "opencode-go", at: now - 10 }, { engine: "opencode-go", at: now - 5 }];
const listed = [{ model: { providerID: "opencode-go" }, time: { created: now - 8 } }];
check("one child fulfils one reservation", rules.openReservations(pending, listed, now).length === 1, "wrong");
check("an older child fulfils none", rules.openReservations(pending, [{ model: { providerID: "opencode-go" }, time: { created: now - 9_000 } }], now).length === 2, "wrong");
check("reservations expire", rules.openReservations(pending, [], now + rules.RESERVATION_TTL_MS).length === 0, "kept");

// ── fake service ──
let sessions = [];
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Basic ${Buffer.from("opencode:secret").toString("base64")}`) {
    res.writeHead(401).end();
    return;
  }
  const url = new URL(req.url, "http://127.0.0.1");
  const one = /^\/api\/session\/([^/]+)$/.exec(url.pathname);
  let data;
  if (one) data = sessions.find((s) => s.id === decodeURIComponent(one[1]));
  else if (url.pathname === "/api/session") {
    const parent = url.searchParams.get("parentID");
    data = sessions.filter((s) => parent === null || s.parentID === parent);
  }
  if (data === undefined) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const serviceUp = () =>
  fs.writeFileSync(serviceFile, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: "secret" }));
serviceUp();

const configFile = path.join(home, "opencode.json");
fs.writeFileSync(
  configFile,
  JSON.stringify({ agents: { DEVELOPER: { model: "opencode-go/flash" }, ARCHITECT: { model: "SGLang/qwen" }, DEVELOPER_EXTENDED: {}, WRITER: { model: "deepseek/v4" } } }),
);

const row = (id, provider, parentID, time) => ({ id, parentID, model: { providerID: provider }, time });
const alive = (id, provider, parent) => row(id, provider, parent, { created: Date.now() - 60_000, busy: Date.now() - 1_000, idle: Date.now() - 2_000 });
const done = (id, provider, parent) => row(id, provider, parent, { created: Date.now() - 60_000, busy: Date.now() - 2_000, idle: Date.now() - 1_000 });

const LIMITS = { "opencode-go": { maxDepth: 1, maxChildren: 2 }, SGLang: { maxDepth: 1, maxChildren: 1 } };

async function boot(options = { configPaths: [configFile], engines: LIMITS }) {
  delete globalThis.__opencodeAgentModelGuardState;
  let evaluate;
  const ctx = {
    options: options ?? undefined,
    permission: { hook: async (_name, cb) => ((evaluate = cb), { dispose() {} }) },
  };
  const dispose = await plugin.setup(ctx);
  let n = 0;
  const launch = async (sessionID, target) => {
    const event = { sessionID, action: "subagent", resources: [target], source: { id: `call_${++n}` }, effect: "allow" };
    await evaluate(event);
    return event;
  };
  return { launch, dispose };
}

// ── 4. 2 alive -> 3rd refused ──
sessions = [row("root", "deepseek"), alive("k1", "opencode-go", "root"), alive("k2", "opencode-go", "root")];
let guard = await boot();
let event = await guard.launch("root", "DEVELOPER");
check(
  "3rd launch refused with 2 alive on opencode-go",
  event.effect === "deny" && /opencode-go/.test(event.message) && /allows 2 child/.test(event.message),
  `${event.effect} ${event.message}`,
);
console.log(`  message: ${event.message}`);
guard.dispose();

// ── 12. ledger and reader ──
await new Promise((resolve) => setTimeout(resolve, 100));
const ledgerFile = path.join(home, ".local", "state", "opencode", "launches.jsonl");
const refusedRow = fs.readFileSync(ledgerFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.kind === "refused");
check(
  "the refusal is in the ledger",
  refusedRow?.engine === "opencode-go" && refusedRow?.reason === "children" && refusedRow?.call === event.source.id,
  JSON.stringify(refusedRow),
);
fs.appendFileSync(ledgerFile, `${JSON.stringify({ ts: new Date().toISOString(), kind: "returned", call: event.source.id, tool: "subagent", status: "error" })}\n`);
const reader = execFileSync("python3", [new URL("../launch-ledger.py", import.meta.url).pathname, "10"], { env: { ...process.env, HOME: home }, encoding: "utf8" });
check(
  "the reader says the refused call created no child",
  /REFUSED\s+-> DEVELOPER\s+children limit on opencode-go/.test(reader) && /status=error\s+<-- refused by the guard/.test(reader) && !/CALL died/.test(reader),
  reader,
);

// ── 5. they finished -> passes ──
sessions = [row("root", "deepseek"), done("k1", "opencode-go", "root"), done("k2", "opencode-go", "root")];
guard = await boot();
event = await guard.launch("root", "DEVELOPER");
check("launch passes once the children finished", event.effect === "allow", event.message);
guard.dispose();

// ── 6. three at once ──
sessions = [row("root", "deepseek")];
guard = await boot();
const burst = await Promise.all([guard.launch("root", "DEVELOPER"), guard.launch("root", "DEVELOPER"), guard.launch("root", "DEVELOPER")]);
check("3 simultaneous launches: 2 pass, 1 refused", burst.filter((e) => e.effect === "deny").length === 1, burst.map((e) => e.effect).join(","));
guard.dispose();

// ── 7. the child's engine decides ──
sessions = [row("root", "SGLang"), alive("s1", "SGLang", "root"), alive("s2", "SGLang", "root")];
guard = await boot();
event = await guard.launch("root", "DEVELOPER");
check("SGLang children do not count for an opencode-go launch", event.effect === "allow", event.message);
event = await guard.launch("root", "ARCHITECT");
check("an SGLang launch counts the SGLang children", event.effect === "deny" && /SGLang/.test(event.message), event.message);
guard.dispose();

// ── 8. inheritance ──
sessions = [row("root", "opencode-go"), alive("k1", "opencode-go", "root"), alive("k2", "opencode-go", "root")];
guard = await boot();
event = await guard.launch("root", "DEVELOPER_EXTENDED");
check("an agent without a model inherits the session's engine", event.effect === "deny" && /opencode-go/.test(event.message), event.message);
guard.dispose();

// ── 9. depth ──
sessions = [row("root", "deepseek"), alive("kid", "opencode-go", "root")];
guard = await boot();
event = await guard.launch("kid", "DEVELOPER");
check("a subagent may not launch on a maxDepth-1 engine", event.effect === "deny" && /depth limit/.test(event.message) && /opencode-go/.test(event.message), event.message);
guard.dispose();

// ── 10. unlisted engine ──
sessions = [row("root", "deepseek"), alive("w1", "deepseek", "root"), alive("w2", "deepseek", "root"), alive("w3", "deepseek", "root")];
guard = await boot();
event = await guard.launch("root", "WRITER");
check("an engine without an entry is never limited", event.effect === "allow", event.message);
guard.dispose();

// ── 11. no service ──
fs.rmSync(serviceFile);
sessions = [];
guard = await boot();
event = await guard.launch("root", "DEVELOPER");
await new Promise((resolve) => setTimeout(resolve, 100));
const logText = fs.readFileSync(path.join(home, ".local", "state", "opencode", "agent-model-guard.log"), "utf8");
check("no service -> the launch passes", event.effect === "allow", event.message);
check("no service -> the log says so", /service unreachable/.test(logText), "no log line");
guard.dispose();

// ── 13. the limits from core-brain's global config ──
serviceUp();
sessions = [row("root", "opencode-go"), alive("k1", "opencode-go", "root"), alive("k2", "opencode-go", "root")];
guard = await boot(null);
event = await guard.launch("root", "DEVELOPER");
check("no config section -> no limits", event.effect === "allow", event.message);
guard.dispose();
const coreBrainDir = path.join(home, ".config", "core-brain");
fs.mkdirSync(coreBrainDir, { recursive: true });
fs.writeFileSync(
  path.join(coreBrainDir, "config.json"),
  JSON.stringify({ agents: [], agentModelGuard: { enabled: true, configPaths: [configFile], engines: LIMITS } }),
);
guard = await boot(null);
event = await guard.launch("root", "DEVELOPER");
check("the core-brain section's limits apply", event.effect === "deny" && /opencode-go/.test(event.message), event.message);
guard.dispose();

server.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
