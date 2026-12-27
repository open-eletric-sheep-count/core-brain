// The skill-search gate counts first place and top three per kind, and fails on any figure below the
// baseline; its hub holds only the skills of the folder it is given.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drops, figures, format, parseQuestions, score, testHub } from "../measure/measure.mts";

let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };

const questions = parseQuestions([
  "expected\tkind\tquery",
  "alpha\tnear\tfirst place",
  "alpha\tpara\tsecond place",
  "beta\tpara\tnowhere",
  "",
].join("\n"));
check("the header line is skipped and blank lines ignored", questions.length === 3);

const answers: Record<string, string[]> = {
  "first place": ["alpha", "beta"],
  "second place": ["beta", "alpha"],
  "nowhere": ["alpha", "gamma", "delta", "beta"],
};
const report = await score(questions, async (query) => answers[query]);
const { all, near, para } = report.totals;
check("all: 3 questions, 1 first, 2 in the top three (a 4th place does not count)",
  all.questions === 3 && all.first === 1 && all.top3 === 2);
check("each kind is counted on its own", near.first === 1 && para.questions === 2 && para.first === 0 && para.top3 === 1);
check("misses name the question and what came instead", report.misses.length === 2 && report.misses[1].includes("nowhere\t-> alpha, gamma, delta"));
check("the report gives first place as a percentage", format(report, false).includes("all: 3 questions · 1st 33.3% · top 3 66.7%"));
check("misses are listed only when asked", !format(report, false).includes("Not first") && format(report, true).includes("Not first (2):"));

const now = figures(report);
check("equal figures pass the gate", drops(now, now).length === 0);
check("a figure below the baseline fails the gate and is named",
  drops(now, { ...now, para: { first: 10, top3: now.para.top3 } }).join() === "para first: 0% < 10%");
check("a group missing from today's run counts as zero", drops(now, { other: { first: 1, top3: 0 } }).length === 1);

const skillsDir = mkdtempSync(join(tmpdir(), "skill-measure-skills-"));
for (const id of ["one", "two"]) {
  mkdirSync(join(skillsDir, id));
  writeFileSync(join(skillsDir, id, "SKILL.md"), `---\nname: ${id}\ndescription: Skill ${id}. Use when testing.\n---\n`);
}
mkdirSync(join(skillsDir, "no-manifest"));
const hub = await testHub(skillsDir);
const indexed = JSON.parse(readFileSync(join(hub, "skills-index.json"), "utf8")).skills.map((s: { id: string }) => s.id).sort();
check("the test hub indexes only the given folder's skills", indexed.join() === "one,two");
check("the test hub is the one the search reads", process.env.CORE_BRAIN_HOME === hub);
check("the test hub starts with an empty skills.db, so the seed is not copied in", readFileSync(join(hub, "skills.db")).length === 0);
for (const dir of [skillsDir, hub]) rmSync(dir, { recursive: true, force: true });

if (failures > 0) {
  console.error(`measure selftest: ${failures} FAIL`);
  process.exit(1);
}
console.log("measure selftest: all passed");
