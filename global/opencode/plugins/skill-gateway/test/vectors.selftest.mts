// The active search by words and meaning: skill vectors kept in skills.db, recomputed only when a
// description's MD5 changes, and a search that finds a skill by meaning when no word matches.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = mkdtempSync(join(tmpdir(), "skill-vectors-"));
process.env.CORE_BRAIN_HOME = root;
mkdirSync(root, { recursive: true });
const skills = [
  { id: "subtitles-tools", name: "subtitles-tools", description: "Downloads subtitles for movies.", path: "/x" },
  { id: "laya", name: "laya", description: "Decision model that returns probabilities.", path: "/y" },
];
const writeIndex = () => writeFileSync(join(root, "skills-index.json"), JSON.stringify({ skills }));
writeIndex();

const meaning: Record<string, number[]> = {
  "subtitles tools: Downloads subtitles for movies.": [1, 0],
  "subtitles tools: Downloads subtitle files for films.": [1, 0],
  "laya: Decision model that returns probabilities.": [0, 1],
  "get a caption file for my movie": [0.9, 0.1],
  "laya": [0.2, 0.8],
};
let calls = 0;
const embedder = {
  id: "fixture", dim: 2, revision: "fixture",
  embed(text: string) {
    calls += 1;
    if (!meaning[text]) throw new Error(`no fixture vector for ${text}`);
    return meaning[text];
  },
};

const { searchSkills } = await import("../skill-vectors.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const ids = (hits: { skill: { id: string } }[]) => hits.map((hit) => hit.skill.id);

const byMeaning = await searchSkills("get a caption file for my movie", 3, () => true, embedder);
check("a question with none of the description's words finds the skill by meaning", ids(byMeaning)[0] === "subtitles-tools");
const db = new DatabaseSync(join(root, "skills.db"));
const rows = () => db.prepare("SELECT id, md5 FROM skill_vectors ORDER BY id").all() as { id: string; md5: string }[];
check("every skill's vector is stored in skills.db", rows().map((row) => row.id).join(",") === "laya,subtitles-tools");

calls = 0;
await searchSkills("laya", 3, () => true, embedder);
check("an unchanged skill is not embedded again (only the question is)", calls === 1);
check("an exact name still comes first", ids(await searchSkills("laya", 3, () => true, embedder))[0] === "laya");

const before = rows().find((row) => row.id === "subtitles-tools")!.md5;
skills[0].description = "Downloads subtitle files for films.";
skills.splice(1, 1);
writeIndex();
calls = 0;
await searchSkills("get a caption file for my movie", 3, () => true, embedder);
check("a changed description is embedded again, and only that one", calls === 2);
check("its MD5 changes", rows().find((row) => row.id === "subtitles-tools")!.md5 !== before);
check("a removed skill leaves skills.db", rows().length === 1);

const broken = { ...embedder, embed() { throw new Error("model down"); } };
const fallback = await searchSkills("subtitles movies", 3, () => true, broken);
check("with the model down the search still answers by words", ids(fallback)[0] === "subtitles-tools");
check("a skill the agent may not see is never returned", (await searchSkills("subtitles", 3, (id) => id !== "subtitles-tools", embedder)).length === 0);

db.close();
rmSync(root, { recursive: true, force: true });
console.log(failures === 0 ? "vectors selftest: all passed" : `vectors selftest: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
