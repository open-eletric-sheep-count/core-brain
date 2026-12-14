// test/help.test.mts — `crontab.mts help` and `status` against temp configs (HOME is a temp dir).
//
// Run: node test/help.test.mts
//
// Pinned:
//   1. help prints the eight sections, in the house order, and exits 0;
//   2. "Configured now" reflects the config file: each job's name, type, interval, agent/command, enabled;
//   3. changing the config changes the output (no hard-coded values);
//   4. the jobs listed are exactly the ones the plugin's parseConfig keeps (an invalid row is dropped by both);
//   5. no config file -> help says so; unknown command -> exit 2 and says so;
//   6. status prints each job's last run (state.json) and last sessions.log line; help/status write nothing.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { parseConfig } from "../index.ts";

const script = new URL("../crontab.mts", import.meta.url).pathname;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "crontab-help-"));
const env = { ...process.env, HOME: home, OPENCODE_SERVICE_FILE: path.join(home, "service.json") };
delete env.CRONTAB_CONFIG;

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};
const run = (...args) => spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
const writeConfig = (doc) => {
  const file = path.join(home, "config.json");
  fs.writeFileSync(file, JSON.stringify(doc));
  return file;
};
const section = (text, name) => {
  const lines = text.split("\n");
  const start = lines.indexOf(name);
  const end = lines.findIndex((l, i) => i > start && /^[A-Z]/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
};

const doc = {
  enabled: true,
  tickSeconds: 15,
  schedules: [
    { id: "nightly", type: "prompt", everySeconds: 7200, enabled: true, agent: "ORACLE", title: "dream-{timestamp}", prompt: "go" },
    { id: "legacy", everyMinutes: 5, enabled: false, prompt: "old" },
    { id: "rescan", type: "script", everySeconds: 30, enabled: true, command: "echo hi", cwd: "/tmp", timeoutSeconds: 9 },
    { id: "broken", type: "script", everySeconds: 30, enabled: true },
  ],
};
const file = writeConfig(doc);

// 1. layout
const help = run("help", "--config", file);
check("help exits 0", help.status === 0, `status ${help.status} ${help.stderr}`);
const order = ["What it does", "When it runs", "Configured now", "Accepted commands", "Where it is configured", "Where to look", "When it is refused"];
const at = order.map((h) => help.stdout.split("\n").indexOf(h));
check("help starts with CRONTAB — one line", /^CRONTAB — /.test(help.stdout), help.stdout.slice(0, 80));
check("all sections present, in order", at.every((i) => i > 0) && at.every((i, k) => k === 0 || i > at[k - 1]), JSON.stringify(at));
for (const alias of [["--help"], ["-h"], []]) {
  const r = run(...alias, "--config", file);
  check(`"${alias[0] ?? "(none)"}" prints the same help`, r.status === 0 && r.stdout === help.stdout, r.stderr);
}

// 2. Configured now reflects the file
const now = section(help.stdout, "Configured now");
const jobLine = (id) => now.split("\n").find((l) => l.trim().startsWith(`${id} `)) ?? "";
check("config file path shown", now.includes(file), now);
check("tick read from config", /every 15 s/.test(now), now);
check("nightly: prompt, 7200 s, enabled, agent", /prompt\s+every 7200 s \(2 h\)\s+enabled\s+agent=ORACLE/.test(jobLine("nightly")), jobLine("nightly"));
check("legacy everyMinutes 5 -> 300 s, disabled", /every 300 s \(5 min\)\s+disabled/.test(jobLine("legacy")), jobLine("legacy"));
check("rescan: script, command, cwd, timeout", /script\s+every 30 s\s+enabled\s+command="echo hi" cwd=\/tmp timeout=9 s/.test(jobLine("rescan")), jobLine("rescan"));
check("invalid row is not listed and is counted", jobLine("broken") === "" && /3 valid, 2 enabled, 1 invalid row\(s\) dropped/.test(now), now);

// 4. agreement with the plugin's parser
const silent = console.warn;
console.warn = () => {};
const parsed = parseConfig(doc);
console.warn = silent;
const listed = now.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((id) => ["nightly", "legacy", "rescan", "broken"].includes(id));
check("help lists exactly parseConfig's jobs", JSON.stringify(listed) === JSON.stringify(parsed.schedules.map((s) => s.id)), `${listed} vs ${parsed.schedules.map((s) => s.id)}`);

// 3. change the config -> the output changes
writeConfig({ ...doc, enabled: false, schedules: [{ ...doc.schedules[0], everySeconds: 60, enabled: false, agent: "MUSE" }] });
const changed = section(run("help", "--config", file).stdout, "Configured now");
check("master switch now disabled", /master switch\s+disabled/.test(changed), changed);
check("nightly now 60 s, disabled, agent MUSE", /every 60 s \(1 min\)\s+disabled\s+agent=MUSE/.test(changed), changed);
check("removed jobs are gone", !/rescan|legacy/.test(changed), changed);
const viaEnv = spawnSync(process.execPath, [script, "help"], { env: { ...env, CRONTAB_CONFIG: file }, encoding: "utf8" });
check("CRONTAB_CONFIG env selects the config", section(viaEnv.stdout, "Configured now") === changed, viaEnv.stdout);

// 5. no config / unknown command
const missing = run("help", "--config", path.join(home, "nope.json"));
check("no config -> says so, exit 0", missing.status === 0 && /no config file/.test(section(missing.stdout, "Configured now")), missing.stdout);
const unknown = run("frobnicate", "--config", file);
check("unknown command -> exit 2 and named", unknown.status === 2 && /no command called "frobnicate"/.test(unknown.stderr), unknown.stderr);

// 6. status
writeConfig(doc);
const stateDir = path.join(home, ".local", "state", "opencode", "crontab");
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, "state.json"), JSON.stringify({ nightly: "2026-12-01T00:00:00.000Z" }));
fs.writeFileSync(path.join(stateDir, "sessions.log"), [
  "2026-11-30T00:00:00.000Z | dream-20261130-0000 | ses_a | 1m 00s | outcome=succeeded | errors=0 | deleted=yes | -",
  "2026-12-01T00:00:00.000Z | dream-20261201-0000 | ses_b | 2m 00s | outcome=failed | errors=1 | deleted=yes | ERROR x",
  "2026-12-01T01:00:00.000Z | session-20261201-0100 | ses_c | 0m 10s | outcome=succeeded | errors=0 | deleted=yes | -",
].join("\n") + "\n");
const before = fs.readdirSync(stateDir).map((f) => fs.readFileSync(path.join(stateDir, f), "utf8")).join("|");
const status = run("status", "--config", file);
check("status exits 0", status.status === 0, status.stderr);
check("status: nightly last run from state.json", /nightly[^\n]*\n\s+last run\s+2026-12-01T00:00:00.000Z/.test(status.stdout), status.stdout);
check("status: nightly last log is its latest dream- line", /ses_b/.test(status.stdout) && !/ses_a/.test(status.stdout), status.stdout);
check("status: legacy (session- title) gets the session- line", /legacy[\s\S]*ses_c/.test(status.stdout), status.stdout);
check("status: script job says it writes no sessions.log line", /rescan[\s\S]*script jobs write no sessions.log line/.test(status.stdout), status.stdout);
const after = fs.readdirSync(stateDir).map((f) => fs.readFileSync(path.join(stateDir, f), "utf8")).join("|");
check("help and status wrote nothing", before === after && fs.readdirSync(stateDir).length === 2, fs.readdirSync(stateDir).join(","));

fs.rmSync(home, { recursive: true, force: true });
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
