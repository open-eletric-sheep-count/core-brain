// test/schedule.selftest.mts — the rules behind the scheduler, with no timer and no session.
//
// What is pinned:
//   1. a disabled config fires nothing, whatever the schedules say;
//   2. a schedule with `enabled:false` never fires;
//   3. a schedule that never ran is due immediately;
//   4. the interval is counted from the LAST RUN, not from boot;
//   5. invalid rows are dropped, never guessed;
//   6. `tickSeconds` has a floor of 5;
//   7. session titles are standardised (`session-YYYYMMDD-HHMM`);
//   8. idle ignores the scheduler's own sessions (a dream session must not reset the clock);
//   9. `{idleHours}` and `{timestamp}` are substituted in the prompt.
//  10. `minIdleHours` is parsed and a bad value is dropped, never guessed;
//  11. retention only elects the scheduler's own sessions, and only past the window;
//  12. `agent` is parsed (trimmed) and a blank one is dropped;
//  13. a session counts as finished only when its last turn ended and nothing ran after it;
//  14. only the scheduler's own finished sessions are reaped, and the log line keeps the error.

import fs from "node:fs";
import {
  parseConfig,
  intervalSeconds,
  resolveCwd,
  dueSchedules,
  formatTimestamp,
  titleFor,
  isSchedulerSession,
  idleHours,
  fillPrompt,
  staleSessions,
  isFinished,
  finishedSessions,
  passLine,
  digestFromMessages,
} from "../index.ts";

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

const schedule = (overrides = {}) => ({
  id: "s1",
  everyMinutes: 1,
  prompt: "Answer with the single word OK.",
  enabled: true,
  ...overrides,
});

const config = (overrides = {}) => parseConfig({ enabled: true, tickSeconds: 30, schedules: [schedule()], ...overrides });

// 1. master switch
const off = parseConfig({ enabled: false, schedules: [schedule()] });
check("master switch off fires nothing", dueSchedules(off, {}, Date.now()).length === 0, "fired while off");

// 2. entry switch
const disabledEntry = parseConfig({ enabled: true, schedules: [schedule({ enabled: false })] });
check("entry switch off fires nothing", dueSchedules(disabledEntry, {}, Date.now()).length === 0, "fired while disabled");

// 3. never ran
const fresh = config();
check("never ran = due now", dueSchedules(fresh, {}, Date.now()).length === 1, "not due");

// 4. interval counted from the last run
const now = Date.parse("2026-11-18T15:00:00.000Z");
const thirtySecondsAgo = new Date(now - 30_000).toISOString();
const twoMinutesAgo = new Date(now - 120_000).toISOString();
check("30 s after a 1-minute run is not due", dueSchedules(fresh, { s1: thirtySecondsAgo }, now).length === 0, "fired early");
check("2 minutes after is due", dueSchedules(fresh, { s1: twoMinutesAgo }, now).length === 1, "did not fire");

// 5. invalid rows dropped
const dirty = parseConfig({
  enabled: true,
  schedules: [
    schedule(),
    { id: "", everyMinutes: 5, prompt: "x", enabled: true },
    { id: "no-interval", everyMinutes: 0, prompt: "x", enabled: true },
    { id: "no-prompt", everyMinutes: 5, prompt: "   ", enabled: true },
  ],
});
check("invalid rows are dropped", (dirty.schedules ?? []).length === 1, JSON.stringify(dirty.schedules));

// 6. tick floor
const tiny = parseConfig({ enabled: true, tickSeconds: 1, schedules: [] });
check("tickSeconds floor is 5", tiny.tickSeconds === 5, String(tiny.tickSeconds));

// 7. standardised titles
const stamp = formatTimestamp(new Date(2026, 10, 18, 16, 32)); // local time, month is 0-based
check("timestamp format YYYYMMDD-HHMM", stamp === "20261118-1632", stamp);
check("default title uses the template",
  titleFor(schedule(), new Date(2026, 10, 18, 16, 32)) === "session-20261118-1632",
  titleFor(schedule(), new Date(2026, 10, 18, 16, 32)));
check("a custom title still gets the timestamp",
  titleFor(schedule({ title: "crontab: {timestamp}" }), new Date(2026, 10, 18, 16, 32)) === "crontab: 20261118-1632",
  "template not filled");

// 8. idle ignores the scheduler's own sessions
const prefixes = ["session-", "crontab:"];
const base = Date.parse("2026-11-18T16:00:00.000Z");
const sessions = [
  { title: "session-20261118-1600", time: { updated: base } },       // scheduler's own
  { title: "crontab: test-ok", time: { updated: base } },            // scheduler's own
  { title: "My session", time: { updated: base - 5 * 3_600_000 } },  // USER activity, 5 h old
];
const idle = idleHours(sessions, base, prefixes);
check("idle counts the USER's last activity, not the scheduler's", Math.abs(idle - 5) < 0.01, String(idle));
check("an empty list reports zero", idleHours([], base, prefixes) === 0, "not zero");
check("isSchedulerSession matches the prefixes",
  isSchedulerSession("session-20261118-1600", prefixes) && isSchedulerSession("crontab: x", prefixes) &&
  !isSchedulerSession("My session", prefixes), "prefix match wrong");

// 9. placeholders
const filled = fillPrompt("idle {idleHours} h at {timestamp}", { idleHours: 4.37, timestamp: "20261118-1632" });
check("placeholders substituted", filled === "idle 4.3 h at 20261118-1632", filled);

// 10. minIdleHours
const gated = parseConfig({ enabled: true, schedules: [schedule({ minIdleHours: 4 })] });
check("minIdleHours is parsed", gated.schedules?.[0]?.minIdleHours === 4, String(gated.schedules?.[0]?.minIdleHours));
const badGate = parseConfig({ enabled: true, schedules: [schedule({ minIdleHours: -2 })] });
check("a negative minIdleHours is dropped", badGate.schedules?.[0]?.minIdleHours === undefined, String(badGate.schedules?.[0]?.minIdleHours));
const noGate = parseConfig({ enabled: true, schedules: [schedule()] });
check("no minIdleHours means no gate", noGate.schedules?.[0]?.minIdleHours === undefined, "gate invented");

// 12. agent
const withAgent = parseConfig({ enabled: true, schedules: [schedule({ agent: " ORACLE " })] });
check("agent is parsed and trimmed", withAgent.schedules?.[0]?.agent === "ORACLE", String(withAgent.schedules?.[0]?.agent));
const noAgent = parseConfig({ enabled: true, schedules: [schedule({ agent: "   " })] });
check("a blank agent is dropped", noAgent.schedules?.[0]?.agent === undefined, String(noAgent.schedules?.[0]?.agent));
check("no agent means no agent key", parseConfig({ enabled: true, schedules: [schedule()] }).schedules?.[0]?.agent === undefined, "agent invented");

// 11. retention
const retention = parseConfig({ enabled: true, sessionRetentionDays: 7, schedules: [] });
check("sessionRetentionDays is parsed", retention.sessionRetentionDays === 7, String(retention.sessionRetentionDays));
check("retention defaults to off", parseConfig({ enabled: true, schedules: [] }).sessionRetentionDays === 0, "not zero");
const day = 86_400_000;
const eightDaysAgo = base - 8 * day;
const candidates = [
  { id: "ses_old_dream", title: "dream-20261117-0300", time: { updated: eightDaysAgo } }, // stale, scheduler's
  { id: "ses_new_dream", title: "dream-20261118-1500", time: { updated: base - 3_600_000 } }, // fresh
  { id: "ses_old_user", title: "My session", time: { updated: eightDaysAgo } }, // never the USER's
  { id: "ses_old_session", title: "session-20261117-0300", time: { updated: eightDaysAgo } }, // stale, scheduler's
  { title: "dream-without-id", time: { updated: eightDaysAgo } }, // no id, cannot be deleted
];
const stale = staleSessions(candidates, ["dream-", "session-"], 7, base);
check("retention elects only the scheduler's own stale sessions",
  stale.length === 2 && stale.includes("ses_old_dream") && stale.includes("ses_old_session"),
  JSON.stringify(stale));
check("retention off deletes nothing", staleSessions(candidates, ["dream-", "session-"], 0, base).length === 0, "deleted while off");

// 13. finished
const grace = 60_000;
check("no idle means still running", isFinished({ time: { busy: base } }, base, grace) === false, "running session counted as finished");
check("busy newer than idle means still running",
  isFinished({ time: { idle: base - 5_000, busy: base - 1_000 } }, base, grace) === false, "busy session counted as finished");
check("idle just now is not finished yet",
  isFinished({ time: { idle: base - 10_000 } }, base, grace) === false, "grace window ignored");
check("idle past the grace is finished",
  isFinished({ time: { idle: base - 120_000, busy: base - 300_000 } }, base, grace) === true, "finished session missed");

// 14. reaping
const rows = [
  { id: "ses_dream_done", title: "dream-20261128-0700", outcome: "succeeded", time: { created: base - 600_000, idle: base - 120_000, busy: base - 180_000 } },
  { id: "ses_dream_live", title: "dream-20261128-0900", time: { created: base - 60_000, idle: base - 30_000, busy: base - 5_000 } },
  { id: "ses_user", title: "Minha sessão", time: { idle: base - 600_000 } },
];
const reaped = finishedSessions(rows, ["dream-", "session-"], base, grace);
check("only the scheduler's finished sessions are reaped",
  reaped.length === 1 && reaped[0].id === "ses_dream_done", JSON.stringify(reaped.map((row) => row.id)));
const line = passLine(rows[0], { errors: ["ERROR: core-brain could not resolve the running agent"], lastText: "" }, true, base);
check("the log line keeps the error and the delete outcome",
  line.includes("ses_dream_done") && line.includes("errors=1") && line.includes("deleted=yes") && line.includes("could not resolve"),
  line);
check("a clean pass logs its last words", passLine(rows[0], { errors: [], lastText: "nada para sonhar esta noite" }, false, base).includes("nada para sonhar"),
  "last text lost");

// 15. seconds, and the two kinds of schedule (USER, 2026-12-12)
const kinds = parseConfig({
  enabled: true,
  schedules: [
    { id: "scan", type: "script", everySeconds: 30, command: "node x.mjs", enabled: true },
    { id: "old", everyMinutes: 2, prompt: "legacy row", enabled: true },
    { id: "script-without-command", type: "script", everySeconds: 10, enabled: true },
    { id: "prompt-without-text", type: "prompt", everySeconds: 10, enabled: true },
  ],
});
check("a script row is kept and a script without a command is dropped",
  kinds.schedules.some((row) => row.id === "scan") && !kinds.schedules.some((row) => row.id === "script-without-command"),
  JSON.stringify(kinds.schedules.map((row) => row.id)));
check("a prompt without text is dropped too",
  !kinds.schedules.some((row) => row.id === "prompt-without-text"), "invalid prompt row survived");
check("everySeconds is the interval, and legacy minutes are converted",
  intervalSeconds(kinds.schedules[0]) === 30 && intervalSeconds(kinds.schedules[1]) === 120,
  `${intervalSeconds(kinds.schedules[0])} / ${intervalSeconds(kinds.schedules[1])}`);
check("due is counted in seconds, not minutes",
  dueSchedules(kinds, { scan: new Date(base - 31_000).toISOString(), old: new Date(base - 119_000).toISOString() }, base)
    .some((row) => row.id === "scan") &&
  !dueSchedules(kinds, { scan: new Date(base - 31_000).toISOString(), old: new Date(base - 119_000).toISOString() }, base)
    .some((row) => row.id === "old"),
  "seconds were not honoured");

// 16. a provider that is down reaches the log: its failure lives on the message, not on a tool
//     (2026-11-09 — a pass that died with ECONNREFUSED was written as errors=0)
const providerDown = digestFromMessages([
  { type: "user", content: [{ type: "text", text: "run" }] },
  {
    type: "assistant",
    error: { type: "ProviderError", message: "ECONNREFUSED 127.0.0.1:11434", status: 502 },
    content: [{ type: "text", text: "trying" }],
  },
]);
check("a message-level failure reaches the digest",
  providerDown.errors[0] === "ERROR ProviderError 502: ECONNREFUSED 127.0.0.1:11434",
  JSON.stringify(providerDown.errors));
check("a message-level failure still keeps the pass's last words",
  providerDown.lastText === "trying", providerDown.lastText);
check("a clean assistant message invents no error",
  digestFromMessages([{ type: "assistant", content: [{ type: "text", text: "done" }] }]).errors.length === 0,
  "a phantom error appeared");
check("an error without a message is not turned into one",
  digestFromMessages([{ type: "assistant", error: { type: "ProviderError" }, content: [] }]).errors.length === 0,
  "an empty message became an error");

// --- cwd of a script job: `~` and relative paths (spawn takes cwd literally).
check("cwd absent = the plugin folder", resolveCwd(undefined, "/p/crontab", "/h") === "/p/crontab", resolveCwd(undefined, "/p/crontab", "/h"));
check("cwd ~/x = the home", resolveCwd("~/.config/x", "/p/crontab", "/h") === "/h/.config/x", resolveCwd("~/.config/x", "/p/crontab", "/h"));
check("cwd relative = beside the plugin", resolveCwd("../skill-gateway", "/p/crontab", "/h") === "/p/skill-gateway", resolveCwd("../skill-gateway", "/p/crontab", "/h"));
check("cwd absolute = as written", resolveCwd("/srv/x", "/p/crontab", "/h") === "/srv/x", resolveCwd("/srv/x", "/p/crontab", "/h"));
{
  const shipped = JSON.parse(fs.readFileSync(new URL("../config.json", import.meta.url), "utf8"));
  const homeBound = (shipped.schedules ?? []).filter((s) => typeof s.cwd === "string" && (s.cwd.startsWith("~") || s.cwd.startsWith("/home/")));
  check("the shared config names no home", homeBound.length === 0, homeBound.map((s) => `${s.id}: ${s.cwd}`).join(", "));
}

console.log(failures === 0 ? "CRONTAB OK" : `CRONTAB FAILED (${failures})`);
process.exitCode = failures === 0 ? 0 : 1;
