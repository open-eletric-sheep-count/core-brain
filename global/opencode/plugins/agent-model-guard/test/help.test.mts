// test/help.test.mts — `guard.mts help` and `launch-ledger.sh help` against temp configs.
//
// Run: node test/help.test.mts
//
// HOME and CORE_BRAIN_HOME point at temp dirs: the real config, log and ledger are never read.
// Pinned:
//   1. help prints the eight sections in the house order and exits 0 (help, --help, -h, no command);
//   2. "Configured now" shows the config file used, enabled, every engine with maxDepth/maxChildren
//      ("no limit" for a limit left out) and "any other engine  no limit";
//   3. the limits printed are the plugin's own (resolveOptions from launch-rules.ts);
//   4. changing the config changes the output; CORE_BRAIN_HOME selects the file;
//   5. no config file / no section -> says so, no limits; unknown command -> exit 2;
//   6. launch-ledger.sh help prints the same layout, a bad N is refused; nothing is written.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveOptions } from "../launch-rules.ts";

const here = path.dirname(new URL(import.meta.url).pathname);
const guard = path.join(here, "..", "guard.mts");
const ledgerSh = path.join(here, "..", "launch-ledger.sh");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "amg-help-"));
const brain = path.join(home, "brain");
fs.mkdirSync(brain);
const baseEnv = { ...process.env, HOME: home, OPENCODE_SERVICE_FILE: path.join(home, "service.json") };
delete baseEnv.CORE_BRAIN_HOME;
const brainEnv = { ...baseEnv, CORE_BRAIN_HOME: brain };

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};
const nodeArgs = process.execArgv.includes("--experimental-strip-types") ? ["--experimental-strip-types"] : [];
const run = (env, ...args) => spawnSync(process.execPath, [...nodeArgs, guard, ...args], { env, encoding: "utf8" });
const section = (text, name) => {
  const lines = text.split("\n");
  const start = lines.indexOf(name);
  const end = lines.findIndex((l, i) => i > start && /^[A-Z]/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
};
const ORDER = ["What it does", "When it runs", "Configured now", "Accepted commands", "Where it is configured", "Where to look", "When it is refused"];
const inOrder = (text) => {
  const at = ORDER.map((h) => text.split("\n").indexOf(h));
  return at.every((i) => i > 0) && at.every((i, k) => k === 0 || i > at[k - 1]);
};
const writeConfig = (dir, doc) => fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(doc));

const section1 = { enabled: true, engines: { SGLang: { maxDepth: 1, maxChildren: 1 }, "opencode-go": { maxDepth: 2, maxChildren: 3 }, onlyDepth: { maxDepth: 4 }, junk: {} } };
writeConfig(brain, { agents: [], agentModelGuard: section1 });

// 1. layout
const help = run(brainEnv, "help");
check("help exits 0", help.status === 0, `${help.status} ${help.stderr}`);
check("help starts with AGENT-MODEL-GUARD — one line", /^AGENT-MODEL-GUARD — /.test(help.stdout), help.stdout.slice(0, 80));
check("all sections present, in order", inOrder(help.stdout), help.stdout);
for (const alias of [["--help"], ["-h"], []]) {
  const r = run(brainEnv, ...alias);
  check(`"${alias[0] ?? "(none)"}" prints the same help`, r.status === 0 && r.stdout === help.stdout, r.stderr);
}

// 2 + 3. Configured now = the plugin's resolved options
const now = section(help.stdout, "Configured now");
check("config file used is CORE_BRAIN_HOME's", now.includes(`${path.join(brain, "config.json")} (from CORE_BRAIN_HOME)`), now);
check("enabled yes", /enabled\s+yes/.test(now), now);
const resolved = resolveOptions(section1);
for (const [name, l] of Object.entries(resolved.engines)) {
  const want = `engine ${name}`;
  const line = now.split("\n").find((x) => x.trim().startsWith(`${want} `)) ?? "";
  const d = l.maxDepth === Infinity ? "no limit" : String(l.maxDepth);
  const c = l.maxChildren === Infinity ? "no limit" : String(l.maxChildren);
  check(`${name}: maxDepth=${d} maxChildren=${c} as the plugin resolves it`, line.includes(`maxDepth=${d}`) && line.includes(`maxChildren=${c}`), line);
}
check("onlydepth: a limit left out reads 'no limit'", /engine onlydepth\s+maxDepth=4\s+maxChildren=no limit/.test(now), now);
check("an entry without limits is not listed (as in the plugin)", !/junk/.test(now), now);
check("unlisted engines: no limit", /any other engine\s+no limit/.test(now), now);
check("where to look: log and ledger under the temp HOME", section(help.stdout, "Where to look").includes(path.join(home, ".local", "state", "opencode", "agent-model-guard.log")) && section(help.stdout, "Where to look").includes("launches.jsonl"), section(help.stdout, "Where to look"));

// 4. change the config -> the output changes
writeConfig(brain, { agentModelGuard: { enabled: false, engines: { deepseek: { maxChildren: 5 } }, maxLaunchMinutes: 7 } });
const changed = section(run(brainEnv, "help").stdout, "Configured now");
check("enabled now no", /enabled\s+no/.test(changed), changed);
check("engines now only deepseek", /engine deepseek\s+maxDepth=no limit\s+maxChildren=5/.test(changed) && !/sglang|opencode-go/.test(changed), changed);
check("maxLaunchMinutes read", /stale launch after\s+7 min/.test(changed), changed);

// HOME fallback: without CORE_BRAIN_HOME the file is ~/.config/core-brain/config.json
const homeBrain = path.join(home, ".config", "core-brain");
fs.mkdirSync(homeBrain, { recursive: true });
writeConfig(homeBrain, { agentModelGuard: { engines: { SGLang: { maxDepth: 1, maxChildren: 1 } } } });
const viaHome = section(run(baseEnv, "help").stdout, "Configured now");
check("without CORE_BRAIN_HOME: HOME/.config/core-brain/config.json", viaHome.includes(path.join(homeBrain, "config.json")) && !viaHome.includes("from CORE_BRAIN_HOME") && /engine sglang/.test(viaHome), viaHome);

// 5. no config / no section / unknown command
const empty = path.join(home, "empty");
fs.mkdirSync(empty);
const none = run({ ...baseEnv, CORE_BRAIN_HOME: empty }, "help");
check("no config file -> says so, no limits, exit 0", none.status === 0 && /no config file/.test(section(none.stdout, "Configured now")) && /none listed — no launch is limited/.test(none.stdout), none.stdout);
writeConfig(empty, { agents: [] });
const noSection = section(run({ ...baseEnv, CORE_BRAIN_HOME: empty }, "help").stdout, "Configured now");
check("no section -> says so, no limits", /no "agentModelGuard" section/.test(noSection) && /none listed/.test(noSection), noSection);
const unknown = run(brainEnv, "launch");
check("unknown command -> exit 2 and named", unknown.status === 2 && /no command called "launch"/.test(unknown.stderr), unknown.stderr);

// 6. launch-ledger.sh help
const ledgerFile = path.join(home, ".local", "state", "opencode", "launches.jsonl");
const lh = spawnSync("bash", [ledgerSh, "help"], { env: baseEnv, encoding: "utf8" });
check("ledger help exits 0, layout in order", lh.status === 0 && /^LAUNCH-LEDGER — /.test(lh.stdout) && inOrder(lh.stdout), lh.stdout + lh.stderr);
check("ledger help: file does not exist yet", section(lh.stdout, "Configured now").includes(`${ledgerFile} (does not exist yet)`), lh.stdout);
fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
fs.writeFileSync(ledgerFile, '{"kind":"launch_evaluated","target":"A"}\n{"kind":"returned","status":"completed"}\n');
const lh2 = spawnSync("bash", [ledgerSh, "--help"], { env: baseEnv, encoding: "utf8" });
check("ledger help: entry count read live", /\(2 entries\)/.test(lh2.stdout), lh2.stdout);
const bad = spawnSync("bash", [ledgerSh, "abc"], { env: baseEnv, encoding: "utf8" });
check("ledger: bad N refused with exit 2", bad.status === 2 && /positive integer/.test(bad.stderr), bad.stderr);
const ok = spawnSync("bash", [ledgerSh], { env: baseEnv, encoding: "utf8" });
check("ledger: no argument still prints the entries", ok.status === 0 && /DISPATCH\s+-> A/.test(ok.stdout), ok.stdout);
const stateDir = path.dirname(ledgerFile);
check("help wrote nothing (no log, ledger unchanged)", fs.readdirSync(stateDir).join(",") === "launches.jsonl" && fs.readFileSync(ledgerFile, "utf8").split("\n").length === 3, fs.readdirSync(stateDir).join(","));

fs.rmSync(home, { recursive: true, force: true });
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
