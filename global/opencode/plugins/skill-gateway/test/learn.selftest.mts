// Training the active search: an answer «the right skill was X» moves X's vector toward the question
// (more when X lost, a little when it already won) and pushes a wrong winner away. The learned shift
// lives in skills.db and survives a change of the skill's description.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "skill-learn-"));
process.env.CORE_BRAIN_HOME = root;
const skills = [
  { id: "alpha", name: "alpha", description: "First.", path: "/a" },
  { id: "beta", name: "beta", description: "Second.", path: "/b" },
];
const writeIndex = () => writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills }));
writeIndex();
const meaning: Record<string, number[]> = {
  "alpha: First.": [1, 0],
  "alpha: First, reworded.": [1, 0],
  "beta: Second.": [0, 1],
  "zzz": [0.6, 0.8],
};
const embedder = { id: "fixture", dim: 2, revision: "fixture", embed: (text: string) => meaning[text] ?? [0, 0] };

const { searchSkills, learnSkill } = await import("../skill-vectors.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const first = async () => (await searchSkills("zzz", 2, () => true, embedder))[0].skill.id;

check("before training the question finds the wrong skill", (await first()) === "beta");
const answer = await learnSkill("zzz", "alpha", embedder);
check("the answer reports what the search had put first", answer.before === "beta");
for (let round = 0; round < 5 && (await first()) !== "alpha"; round += 1) await learnSkill("zzz", "alpha", embedder);
check("after the answers the right skill comes first", (await first()) === "alpha");
const confirmed = await learnSkill("zzz", "alpha", embedder);
check("a right answer is confirmed, not pushed away", confirmed.before === "alpha" && (await first()) === "alpha");

skills[0].description = "First, reworded.";
writeIndex();
check("the learned shift survives a new description", (await first()) === "alpha");
let unknown = "";
try { await learnSkill("zzz", "nope", embedder); } catch (error) { unknown = (error as Error).message; }
check("an unknown skill is refused by name", unknown.includes("nope"));

rmSync(root, { recursive: true, force: true });
console.log(failures === 0 ? "learn selftest: all passed" : `learn selftest: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
