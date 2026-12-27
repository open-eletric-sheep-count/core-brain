// Skills without search-questions.txt are installed after ONE question to the USER, through a main
// session only. A background worker then takes 5 at a time, one batch right after the other, the main session
// shows the progress every 10%, a worker gone quiet for 30 minutes is reported, and a skill found only in
// a client's home folder is reported once.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "skill-onboarding-"));
const home = join(root, "home");
process.env.CORE_BRAIN_HOME = root;
process.env.HOME = home;
const ids = Array.from({ length: 12 }, (_, n) => `s${String(n + 1).padStart(2, "0")}`);
const entry = (id: string) => {
  const dir = join(root, "skills", id);
  mkdirSync(dir, { recursive: true });
  return { id, name: id, description: `Skill ${id}.`, path: join(dir, "SKILL.md") };
};
const skills = ids.map(entry);
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills }));
const homeSkill = join(home, ".claude", "skills", "stray");
mkdirSync(homeSkill, { recursive: true });
writeFileSync(join(homeSkill, "SKILL.md"), "---\nname: stray\ndescription: Lost.\n---\n");

const { onboardingNotice, answerOnboarding, NOTICE_MARKER } = await import("../skill-onboarding.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const t0 = Date.now();
const at = (minutes: number) => t0 + minutes * 60_000;
const ask = (session: string, minutes: number, main = true) => onboardingNotice({ session, main, now: at(minutes) });
const answer = (value: string, minutes: number, extra: Record<string, unknown> = {}) => answerOnboarding({ answer: value, session: "s1", now: at(minutes), ...extra });
const train = (...names: string[]) => { for (const id of names) writeFileSync(join(root, "skills", id, "search-questions.txt"), "q\n"); };

writeFileSync(join(root, "skill-onboarding.json"), JSON.stringify({ phase: "asked", holder: { session: "old" } }));
check("a state left by the previous version still asks the first question", ask("s0", 0).includes("template: ASK\n"));
rmSync(join(root, "skill-onboarding.json"));
check("a subagent never gets the notice", ask("s1", 0, false) === "");
const first = ask("s1", 0);
check("the first notice asks once for all 12 skills", first.startsWith(NOTICE_MARKER) && first.includes("template: ASK") && first.includes("pending: 12"));
check("it also reports the skill found only in a home folder", first.includes("template: HOME_SKILL") && first.includes("stray"));
check("the question is repeated until the USER answers, in any main session", ask("s2", 1).includes("template: ASK"));
check("the home skill is reported only once", !ask("s2", 1).includes("stray"));

const start = answer("start", 2);
check("«start» tells the main session to launch the background worker", start.includes("subagent") && start.includes("background"));
check("while the worker runs, the question is not repeated", !ask("s1", 2).includes("template: ASK"));
check("a second «start» from another session does not launch another worker", answer("start", 2.5, { session: "s2" }).includes("do NOT launch another worker"));

const firstBatch = answer("next", 3);
check("the worker gets the first 5 skills", ["s01", "s02", "s03", "s04", "s05"].every((id) => firstBatch.includes(id)) && !firstBatch.includes("s06"));
check("asking again before they are done hands out the same 5", answer("next", 4).includes("s01") && !answer("next", 4).includes("s06"));
train("s01", "s02", "s03", "s04", "s05");
const second = answer("next", 5);
check("a finished batch is followed at once by the next 5, with no wait", second.includes("s06") && second.includes("s10") && !second.includes("wait"));

const progress = ask("s1", 6.2);
check("the main session sees the progress in steps of 10% (5 of 12 = 40%)", progress.includes("template: PROGRESS") && progress.includes("percent: 40"));
check("the same step is not shown twice", !ask("s1", 6.3).includes("template: PROGRESS"));
const other = ask("s2", 6.3);
check("another main session hears once that the installation runs elsewhere, with no numbers", other.includes("template: ELSEWHERE") && !other.includes("percent") && !ask("s2", 6.35).includes("ELSEWHERE"));
check("status from another session shows no progress", answer("status", 6.36, { session: "s2" }).includes("another session"));
check("status gives the same progress to a main session that checks", answer("status", 6.4).includes("41% installed (5 of 12)"));

check("a worker that is quiet for 30 minutes is reported as stalled", ask("s1", 37).includes("template: STALLED"));
check("a skill that cannot be written is skipped and remembered", answer("skip", 38, { skills: ["s06"], reason: "no permission" }).includes("s06"));
train("s07", "s08", "s09", "s10");
answer("next", 39);
const last = answer("next", 40.1);
check("the last batch holds the rest", last.includes("s11") && last.includes("s12"));
train("s11", "s12");
check("when nothing is left the worker is told it is done", answer("next", 41.2).includes("done"));
const done = ask("s1", 41.3);
check("another session never gets DONE", !ask("s2", 41.25).includes("DONE"));
check("the session that started shows DONE once, with the skipped skill", done.includes("template: DONE") && done.includes("s06") && !ask("s1", 41.4).includes("DONE"));

writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills: [...skills, entry("s13")] }));
check("a new skill afterwards asks again, once per question until answered", ask("s3", 50).includes("template: ASK_NEW") && ask("s4", 51).includes("added: 1"));
answer("later", 52);
check("«later» stops the question", ask("s4", 53) === "");

const { spawnSync } = await import("node:child_process");
const cli = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "..", "onboarding-cli.mts"), ...args], { encoding: "utf8", env: process.env });
check("the notice carries the installed version for the header", /\nversion: \d+\.\d+\.\d+\n/.test(first));
check("the notice carries the shell command to answer it", first.includes("command: node ") && first.includes("onboarding-cli.mts"));
const status = cli("status");
check("the shell command answers status", status.status === 0 && /installed/.test(status.stdout));
check("the shell command refuses an unknown answer", cli("maybe").status === 2);

writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills: [...skills, entry("s13"), entry("s14")] }));
rmSync(join(root, "skill-onboarding.json"));
const { spawn } = await import("node:child_process");
const race = (session: string) => new Promise<string>((done) => {
  const child = spawn(process.execPath, [join(import.meta.dirname, "..", "onboarding-cli.mts"), "start"], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: session } });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.on("close", () => done(out));
});
const raced = await Promise.all(["r1", "r2", "r3", "r4"].map(race));
check("four «start» at the same instant launch exactly one worker", raced.filter((out) => out.includes("Launch ONE")).length === 1);

rmSync(root, { recursive: true, force: true });
console.log(failures === 0 ? "onboarding selftest: all passed" : `onboarding selftest: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
