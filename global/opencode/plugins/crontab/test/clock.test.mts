#!/usr/bin/env node
// The clock for real: the core-brain service and OpenCode's timer over a disposable home and a stand-in
// OpenCode. Takes about 40 s, because the shortest tick is 5 s.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGINS = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const home = mkdtempSync(join(tmpdir(), "crontab-clock-test."));
const state = join(home, ".local", "state", "opencode");
const claude = join(home, ".claude", "projects", "p", "s.jsonl");
const HOURS = 3_600_000;
let failed = 0;
const check = (ok: boolean, text: string) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${text}`);
};

const created: string[] = [];
const openCode = createServer((request, response) => {
  const answer = (value: object) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (request.method === "GET") return answer({ data: [{ id: "u", title: "work", time: { updated: Date.now() - 10 * HOURS } }] });
  if (request.url === "/api/session") created.push("session");
  answer({ data: { id: "ses_1" } });
});
await new Promise<void>((ready) => openCode.listen(0, "127.0.0.1", ready));

for (const name of ["crontab", "skill-gateway", "skill-usage"]) cpSync(join(PLUGINS, name), join(home, "plugins", name), { recursive: true });
// The whole plugin, not only mcp/: skill-usage imports core-brain/labs.mts (missing it, the service died
// at start and the first two checks failed, found 2026-12-30). Its tests are not needed.
cpSync(join(PLUGINS, "core-brain"), join(home, "plugins", "core-brain"), {
  recursive: true,
  filter: (source) => !source.startsWith(join(PLUGINS, "core-brain", "test")),
});
mkdirSync(dirname(claude), { recursive: true });
mkdirSync(state, { recursive: true });
writeFileSync(join(state, "service.json"), JSON.stringify({ url: `http://127.0.0.1:${(openCode.address() as AddressInfo).port}`, password: "x" }));
writeFileSync(claude, "{}");
const claudeWorked = (hoursAgo: number) => {
  const at = new Date(Date.now() - hoursAgo * HOURS);
  utimesSync(claude, at, at);
};
const configure = (more: object = {}) => {
  rmSync(join(state, "crontab", "state.json"), { force: true });
  writeFileSync(join(home, "plugins", "crontab", "config.json"), JSON.stringify({
    enabled: true, tickSeconds: 5,
    schedules: [{ id: "dream", everySeconds: 3600, enabled: true, minIdleHours: 4, prompt: "dream", ...more }],
  }));
  created.length = 0;
};

const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: "", CORE_BRAIN_MCP_PORT: String(20000 + (process.pid % 20000)) };
delete (env as Record<string, unknown>).CLAUDE_CONFIG_DIR;
delete (env as Record<string, unknown>).OPENCODE_SERVICE_FILE;
let output = "";
// A child stopped by a signal dies before Node writes its coverage (NODE_V8_COVERAGE): it leaves through
// process.exit instead, so a measured run counts the plugin these children run (measured 2026-12-30).
const EXIT_ON_TERM = 'data:text/javascript,process.on("SIGTERM",()=>process.exit(143))';
const start = (args: string[]): ChildProcess => {
  const child = spawn(process.execPath, ["--import", EXIT_ON_TERM, ...args], { env, stdio: ["ignore", "pipe", "inherit"] });
  child.stdout?.on("data", (chunk) => { output += chunk; });
  return child;
};
const service = () => start([join(home, "plugins", "core-brain", "mcp", "http.mts")]);
const openCodeTimer = () => start(["-e",
  `import(${JSON.stringify(join(home, "plugins", "crontab", "index.ts"))}).then((m) => m.default.setup()); setInterval(() => {}, 1000)`]);
const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));
const stop = (child: ChildProcess) => new Promise((done) => { child.once("exit", done); child.kill("SIGTERM"); });

const running: ChildProcess[] = [];
try {
  configure();
  claudeWorked(0);
  const clock = service();
  running.push(clock);
  await wait(7);
  check(created.length === 0 && /skipped — idle 0\.0 h/.test(output), "work in Claude Code is not rest");

  configure({ onlyIf: "echo already dreamed today; exit 1" });
  claudeWorked(10);
  await wait(6);
  check(created.length === 0 && /skipped — already dreamed today/.test(output), "onlyIf says no: no session, and the reason is told");

  configure({ onlyIf: "no-such-command-here" });
  const timer = openCodeTimer();
  running.push(timer);
  await wait(11);
  check(created.length === 1, `with both timers running the job fires once, broken onlyIf or not (${created.length})`);

  await stop(clock);
  writeFileSync(join(state, "crontab", "clock.json"), JSON.stringify({ at: Date.now() - 121_000 }));
  configure();
  await wait(6);
  check(created.length === 1, "without the service, OpenCode keeps the clock");
  await stop(timer);

  openCode.closeAllConnections();
  await new Promise((done) => openCode.close(done));
  configure();
  running.push(service());
  await wait(7);
  const tried = JSON.parse(readFileSync(join(state, "crontab", "state.json"), "utf8")).dream;
  check(Boolean(tried) && /skipped — OpenCode is not running/.test(output), "OpenCode closed: one line, and it is tried again on the next interval");
} finally {
  await Promise.all(running.filter((child) => child.exitCode === null && child.signalCode === null).map(stop));
  openCode.close();
  rmSync(home, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exitCode = failed ? 1 : 0;
