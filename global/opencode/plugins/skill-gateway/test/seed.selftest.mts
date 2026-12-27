// A new install starts from the seed: the vectors of core-brain's own skills, already embedded and
// trained. It does not embed or train them again, and a hub that already has a skills.db keeps its own.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "skill-seed-"));
process.env.CORE_BRAIN_HOME = root;
const folder = (id: string) => { const dir = join(root, "skills", id); mkdirSync(dir, { recursive: true }); return dir; };
const skills = [
  { id: "alpha", name: "alpha", description: "First.", path: join(folder("alpha"), "SKILL.md") },
  { id: "beta", name: "beta", description: "Second.", path: join(folder("beta"), "SKILL.md") },
];
writeFileSync(join(root, "skills", "alpha", "search-questions.txt"), "zzz\n");
let builtAt = 0;
const reindex = () => writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills, builtAt: (builtAt += 1) }));
reindex();
const meaning: Record<string, number[]> = { "alpha: First.": [1, 0], "beta: Second.": [0, 1], "zzz": [0.6, 0.8] };
const embedded: string[] = [];
const embedder = { id: "fixture", dim: 2, revision: "fixture", embed: (text: string) => { embedded.push(text); return meaning[text] ?? [0, 0]; } };

const { searchSkills, seedVectors, trainNewQuestions, VECTORS_FILE } = await import("../skill-vectors.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const first = async (query: string) => (await searchSkills(query, 2, () => true, embedder))[0].skill.id;

await trainNewQuestions(embedder);
check("the build's hub is trained: its question finds alpha", (await first("zzz")) === "alpha");
const seed = join(root, "seed.db");
copyFileSync(VECTORS_FILE, seed);

rmSync(VECTORS_FILE);
check("a new install with no skills.db gets the seed", seedVectors(seed) && existsSync(VECTORS_FILE));
reindex();
embedded.length = 0;
check("the seeded install finds alpha at once", (await first("zzz")) === "alpha");
await trainNewQuestions(embedder);
check("the seeded skills are not embedded again: only the question is", embedded.join() === "zzz");

writeFileSync(join(root, "keep.txt"), readFileSync(VECTORS_FILE));
check("an install that already has skills.db is never replaced by the seed", !seedVectors(seed));
check("…and its file is untouched", readFileSync(VECTORS_FILE).equals(readFileSync(join(root, "keep.txt"))));

rmSync(root, { recursive: true, force: true });
if (failures > 0) {
  console.error(`seed selftest: ${failures} FAIL`);
  process.exit(1);
}
console.log("seed selftest: all passed");
