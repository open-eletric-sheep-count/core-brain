// The skill-search gate: core-brain's own skills (global/skills) are indexed into a throwaway hub,
// trained from zero on their search-questions.txt with the recipe in skill-vectors.mts, and asked the
// questions in questions.tsv, which the training never sees. Every figure must stay at or above
// baseline.json: the same skills and questions give the same numbers on every machine, so a lower one
// means the change made the search worse. Run it before and after any change to the search, the
// training or the SKILL.md description standard.
//
// Usage: node measure.mts [--misses] [--save]
//   --misses  list every question whose skill did not come first
//   --save    raise baseline.json to today's figures (refused while any figure is below it)
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Question { expected: string; kind: string; query: string }
export interface Tally { questions: number; first: number; top3: number }
export interface Report { totals: Record<string, Tally>; misses: string[] }
export type Figures = Record<string, { first: number; top3: number }>;
type Search = (query: string) => Promise<string[]>;

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILLS_DIR = join(HERE, "..", "..", "..", "..", "skills");
const QUESTIONS_FILE = join(HERE, "questions.tsv");
const BASELINE_FILE = join(HERE, "baseline.json");

export function parseQuestions(text: string): Question[] {
  const [, ...lines] = text.trim().split("\n");
  return lines.filter((line) => line.trim()).map((line) => {
    const [expected, kind, query] = line.split("\t");
    return { expected, kind, query };
  });
}

export async function score(questions: Question[], search: Search): Promise<Report> {
  const totals: Record<string, Tally> = {};
  const misses: string[] = [];
  for (const { expected, kind, query } of questions) {
    const ids = (await search(query)).slice(0, 3);
    const position = ids.indexOf(expected) + 1;
    for (const group of ["all", kind]) {
      const tally = (totals[group] ??= { questions: 0, first: 0, top3: 0 });
      tally.questions += 1;
      if (position === 1) tally.first += 1;
      if (position >= 1) tally.top3 += 1;
    }
    if (position !== 1) misses.push(`${kind}\t${expected}\t${query}\t-> ${ids.join(", ") || "(nothing)"}`);
  }
  return { totals, misses };
}

const percent = (part: number, whole: number) => Math.round((1000 * part) / whole) / 10;

export function figures(report: Report): Figures {
  return Object.fromEntries(Object.entries(report.totals).map(([group, t]) =>
    [group, { first: percent(t.first, t.questions), top3: percent(t.top3, t.questions) }]));
}

/** Every figure that fell below the baseline, as "group measure: now < before". */
export function drops(now: Figures, baseline: Figures): string[] {
  const found: string[] = [];
  for (const [group, before] of Object.entries(baseline)) {
    for (const measure of ["first", "top3"] as const) {
      const value = now[group]?.[measure] ?? 0;
      if (value < before[measure]) found.push(`${group} ${measure}: ${value}% < ${before[measure]}%`);
    }
  }
  return found;
}

export function format(report: Report, withMisses: boolean): string {
  const lines = Object.entries(figures(report)).map(([group, f]) =>
    `${group}: ${report.totals[group].questions} questions · 1st ${f.first}% · top 3 ${f.top3}%`);
  if (withMisses) lines.push("", `Not first (${report.misses.length}):`, ...report.misses);
  return lines.join("\n");
}

/**
 * A throwaway hub whose index holds only the skills in `skillsDir`. Its skills.db starts empty, so the
 * seed is not copied in: the skills are embedded and trained from zero.
 */
export async function testHub(skillsDir: string): Promise<string> {
  const hub = mkdtempSync(join(tmpdir(), "skill-measure-"));
  process.env.CORE_BRAIN_HOME = hub;
  writeFileSync(join(hub, "skills.db"), "");
  const { describe } = await import("../skill-gateway.mts");
  const skills = readdirSync(skillsDir).map((id) => describe(join(skillsDir, id), id)).filter(Boolean);
  writeFileSync(join(hub, "skills-index.json"), JSON.stringify({ skills }));
  return hub;
}

async function main(args: string[]): Promise<number> {
  process.env.CORE_BRAIN_MODELS_DIR ||= join(homedir(), ".config", "core-brain", "models");
  if (!existsSync(SKILLS_DIR)) {
    console.log(`SKIP skill-search gate: no core-brain skills at ${SKILLS_DIR} (run it from the repository)`);
    return 0;
  }
  const hub = await testHub(SKILLS_DIR);
  try {
    const { searchSkills, trainNewQuestions } = await import("../skill-vectors.mts");
    try {
      await trainNewQuestions();
    } catch (error) {
      console.log(`SKIP skill-search gate: the meaning model is unavailable (${(error as Error)?.message ?? error})`);
      return 0;
    }
    const search: Search = async (query) => (await searchSkills(query, 3)).map((hit) => hit.skill.id);
    const report = await score(parseQuestions(readFileSync(QUESTIONS_FILE, "utf8")), search);
    console.log(format(report, args.includes("--misses")));
    const baseline: Figures = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, "utf8")) : {};
    const fell = drops(figures(report), baseline);
    if (fell.length > 0) {
      console.log(`FAIL skill-search gate: below baseline.json\n  ${fell.join("\n  ")}`);
      return 1;
    }
    if (args.includes("--save")) {
      writeFileSync(BASELINE_FILE, `${JSON.stringify(figures(report), null, 1)}\n`);
      console.log("baseline.json raised to these figures");
    }
    console.log("PASS skill-search gate: no figure below baseline.json");
    return 0;
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
