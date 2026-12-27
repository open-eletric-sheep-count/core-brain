// A skill that ships search-questions.txt is trained on them by itself: when it first appears and
// whenever the file changes. A skill without the file is left as its description made it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "skill-auto-train-"));
process.env.CORE_BRAIN_HOME = root;
const folder = (id: string) => { const dir = join(root, "skills", id); mkdirSync(dir, { recursive: true }); return dir; };
const skills = [
  { id: "alpha", name: "alpha", description: "First.", path: join(folder("alpha"), "SKILL.md") },
  { id: "beta", name: "beta", description: "Second.", path: join(folder("beta"), "SKILL.md") },
];
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills }));
const meaning: Record<string, number[]> = {
  "alpha: First.": [1, 0],
  "beta: Second.": [0, 1],
  "zzz": [0.6, 0.8],
};
let embeds = 0;
const embedder = { id: "fixture", dim: 2, revision: "fixture", embed: (text: string) => { embeds += 1; return meaning[text] ?? [0, 0]; } };

const { searchSkills, trainNewQuestions, restMs } = await import("../skill-vectors.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const first = async (query: string) => (await searchSkills(query, 2, () => true, embedder))[0].skill.id;

check("without search-questions.txt nothing is trained", (await first("zzz")) === "beta");
await trainNewQuestions(embedder);

writeFileSync(join(root, "skills", "alpha", "search-questions.txt"), "zzz\n");
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills, builtAt: "again" }));
check("a search alone never trains: the training belongs to the service, at low priority", (await first("zzz")) === "beta");
await trainNewQuestions(embedder);
check("a skill's own questions train it: its question now finds it", (await first("zzz")) === "alpha");

embeds = 0;
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills, builtAt: "third" }));
await first("zzz");
await trainNewQuestions(embedder);
check("unchanged questions are not trained again (only the search question is embedded)", embeds === 1);

check("one processor: 90 ms of work rest 10 ms, so the training rests 10% of the time", restMs(90, 10, 1) === 10);
check("twelve processors rest twelve times less", Math.abs(restMs(90, 10, 12) - 10 / 12) < 0.1);
check("a rest of 0% never stops", restMs(90, 0, 1) === 0);

writeFileSync(join(root, "skills", "beta", "search-questions.txt"), "yyy\n");
const { DatabaseSync } = await import("node:sqlite");
const trainedOn = () => (new DatabaseSync(join(root, "skills.db")).prepare("SELECT questions_md5 FROM skill_vectors WHERE id = 'beta'").get() as { questions_md5: string | null }).questions_md5;
check("before the timer runs, the new questions file is not trained", trainedOn() === null);
await trainNewQuestions(embedder);
check("a new questions file is trained without a search and without a new index", trainedOn() !== null);

const db = new DatabaseSync(join(root, "skills.db"));
db.prepare("UPDATE skill_vectors SET questions_md5 = 'steps 0.2/0.05/0.1 x5 old', shift = '[9,9]' WHERE id = 'beta'").run();
db.close();
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills, builtAt: "fourth" }));
await trainNewQuestions(embedder);
const beta = new DatabaseSync(join(root, "skills.db")).prepare("SELECT questions_md5, shift FROM skill_vectors WHERE id = 'beta'").get() as { questions_md5: string; shift: string };
check("a skill trained with an older recipe is trained again from zero", beta.questions_md5.startsWith("steps 0.05/0.01/0.02 x8 ") && Math.abs(JSON.parse(beta.shift)[0]) < 2);

rmSync(root, { recursive: true, force: true });
console.log(failures === 0 ? "auto-train selftest: all passed" : `auto-train selftest: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
