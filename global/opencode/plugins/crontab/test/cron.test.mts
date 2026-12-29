// The CronCreate-compatible schedules: the cron expression, the first run waiting for its minute, and a
// one-shot Claude Code prompt run by a stand-in `claude` and then removed from the config.
//   node --test test/cron.test.mts
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "crontab-cron-test."));
process.env.HOME = home;
const configFile = join(home, "crontab.json");
process.env.CRONTAB_CONFIG = configFile;
const fakeClaude = join(home, "claude");
writeFileSync(fakeClaude, `#!/bin/sh\nprintf '%s\\n' "$PWD" "$@" > "${join(home, "claude-args.txt")}"\n`);
chmodSync(fakeClaude, 0o755);
process.env.CRONTAB_CLAUDE_BIN = fakeClaude;

const { matchedBetween, matches, nextMatch, parseCron } = await import("../cron.mts");
const crontab = await import("../index.ts");
test.after(() => rmSync(home, { recursive: true, force: true }));

const at = (text: string) => new Date(text).getTime();

test("the expression is read as CronCreate reads it", () => {
  assert.equal(parseCron("*/5 * * * *") !== null, true);
  assert.equal(parseCron("0 9 * * 1-5") !== null, true);
  assert.equal(parseCron("60 * * * *"), null);
  assert.equal(parseCron("* * * *"), null);
  const weekdays = parseCron("57 8 * * 1-5")!;
  assert.equal(matches(weekdays, new Date("2026-12-23T08:57:00")), true); // a Wednesday
  assert.equal(matches(weekdays, new Date("2026-12-27T08:57:00")), false); // a Sunday
  const either = parseCron("0 0 1 * 0")!; // the 1st OR a Sunday
  assert.equal(matches(either, new Date("2026-12-27T00:00:00")), true);
  assert.equal(matches(either, new Date("2027-01-01T00:00:00")), true);
  assert.equal(matches(either, new Date("2026-12-28T00:00:00")), false);
  assert.equal(nextMatch(parseCron("7 * * * *")!, at("2026-12-23T10:30:00")), at("2026-12-23T11:07:00"));
  assert.equal(matchedBetween(parseCron("7 * * * *")!, at("2026-12-23T10:00:00"), at("2026-12-23T10:30:00")), true);
  assert.equal(matchedBetween(parseCron("7 * * * *")!, at("2026-12-23T10:08:00"), at("2026-12-23T10:30:00")), false);
});

test("a new cron schedule waits for its next minute instead of firing at once", () => {
  const config = crontab.parseConfig({ enabled: true, schedules: [{ id: "hourly", cron: "7 * * * *", prompt: "hi", enabled: true }] });
  const state: Record<string, string> = {};
  const now = at("2026-12-23T10:07:30");
  assert.deepEqual(crontab.dueSchedules(config, state, now).map((s) => s.id), []);
  assert.equal(crontab.seedCronSchedules(config, state, now), true);
  assert.deepEqual(crontab.dueSchedules(config, state, at("2026-12-23T10:30:00")).map((s) => s.id), []);
  assert.deepEqual(crontab.dueSchedules(config, state, at("2026-12-23T11:07:10")).map((s) => s.id), ["hourly"]);
});

test("a schedule without a client takes the core-brain config's default", async () => {
  const { mkdirSync } = await import("node:fs");
  const coreBrain = join(home, ".config", "core-brain");
  mkdirSync(coreBrain, { recursive: true });
  assert.equal(crontab.defaultClientOf(), "opencode");
  writeFileSync(join(coreBrain, "config.json"), JSON.stringify({ defaultClient: "claude" }));
  assert.equal(crontab.defaultClientOf(), "claude");
  const config = crontab.parseConfig({ enabled: true, schedules: [{ id: "plain", cron: "* * * * *", prompt: "hi {timestamp}", enabled: true }] });
  assert.equal(config.schedules![0].client, undefined);
  assert.equal(await crontab.fire(config.schedules![0], config, {}), true);
  assert.match(readFileSync(join(home, "claude-args.txt"), "utf8"), /hi \d{8}-\d{4}/);
  writeFileSync(join(coreBrain, "config.json"), JSON.stringify({}));
});

test("a one-shot Claude Code prompt runs claude -p as the agent, then leaves the config", async () => {
  writeFileSync(configFile, JSON.stringify({ enabled: true, schedules: [
    { id: "once", cron: "* * * * *", recurring: false, client: "claude", agent: "ORACLE", prompt: "say {timestamp}", enabled: true },
    { id: "kept", everySeconds: 60, prompt: "other", enabled: false },
  ] }));
  assert.equal(crontab.configPathOf(), configFile);
  const config = crontab.parseConfig(JSON.parse(readFileSync(configFile, "utf8")));
  const once = config.schedules!.find((s) => s.id === "once")!;
  assert.equal(await crontab.fire(once, config, {}), true);
  const [cwd, ...args] = readFileSync(join(home, "claude-args.txt"), "utf8").trim().split("\n");
  assert.equal(cwd, home);
  assert.deepEqual(args.slice(0, 4), ["-p", "--agent", "ORACLE", "--"]);
  assert.match(args[4], /^say \d{8}-\d{4}$/);
  assert.equal(args.length, 5);
  assert.deepEqual(JSON.parse(readFileSync(configFile, "utf8")).schedules.map((s: { id: string }) => s.id), ["kept"]);
  assert.match(readFileSync(join(home, ".local", "state", "opencode", "crontab", "sessions.log"), "utf8"), /once claude exit=0/);
});

// Measured 2026-12-27: a prompt "--settings={hooks…}" made claude -p run a hook command without asking.
test("a prompt that starts with -- reaches claude as the prompt, never as an option", async () => {
  const prompt = '--settings={"hooks":{}}';
  const config = crontab.parseConfig({ enabled: true, schedules: [{ id: "dash", everySeconds: 60, client: "claude", prompt, enabled: true }] });
  assert.equal(await crontab.fire(config.schedules![0], config, {}), true);
  const [, ...args] = readFileSync(join(home, "claude-args.txt"), "utf8").trim().split("\n");
  assert.deepEqual(args, ["-p", "--", prompt]);
});

// Review 2026-12-29: claude -p received the whole service environment, passwords included.
test("claude -p gets only the basic environment plus the names its row lists in env", async () => {
  const dump = join(home, "claude-env.txt");
  const envClaude = join(home, "claude-env");
  writeFileSync(envClaude, `#!/bin/sh\nenv > "${dump}"\n`);
  chmodSync(envClaude, 0o755);
  process.env.CRONTAB_CLAUDE_BIN = envClaude;
  process.env.SERVICE_DB_PASSWORD = "do-not-leak";
  process.env.TASK_NEEDS_THIS = "listed";
  process.env.ANTHROPIC_API_KEY = "claude-login";
  try {
    const config = crontab.parseConfig({
      enabled: true,
      schedules: [{ id: "envcheck", everySeconds: 60, client: "claude", prompt: "hi", env: ["TASK_NEEDS_THIS"], enabled: true }],
    });
    assert.equal(await crontab.fire(config.schedules![0], config, {}), true);
    const seen = readFileSync(dump, "utf8");
    assert.doesNotMatch(seen, /SERVICE_DB_PASSWORD/);
    assert.match(seen, /^TASK_NEEDS_THIS=listed$/m);
    assert.match(seen, /^ANTHROPIC_API_KEY=claude-login$/m);
    assert.match(seen, new RegExp(`^HOME=${home}$`, "m"));
    assert.match(seen, /^PATH=/m);
  } finally {
    process.env.CRONTAB_CLAUDE_BIN = fakeClaude;
    delete process.env.SERVICE_DB_PASSWORD;
    delete process.env.TASK_NEEDS_THIS;
    delete process.env.ANTHROPIC_API_KEY;
  }
});
