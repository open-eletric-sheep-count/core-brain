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

const { searchSkills, trainingDone } = await import("../skill-vectors.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const first = async (query: string) => (await searchSkills(query, 2, () => true, embedder))[0].skill.id;

check("without search-questions.txt nothing is trained", (await first("zzz")) === "beta");
await trainingDone();

writeFileSync(join(root, "skills", "alpha", "search-questions.txt"), "zzz\n");
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills, builtAt: "again" }));
await first("zzz");
await trainingDone();
check("a skill's own questions train it: its question now finds it", (await first("zzz")) === "alpha");

embeds = 0;
writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills, builtAt: "third" }));
await first("zzz");
await trainingDone();
check("unchanged questions are not trained again (only the search question is embedded)", embeds === 1);

rmSync(root, { recursive: true, force: true });
console.log(failures === 0 ? "auto-train selftest: all passed" : `auto-train selftest: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
