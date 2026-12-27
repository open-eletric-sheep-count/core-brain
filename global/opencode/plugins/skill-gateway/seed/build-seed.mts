// Writes seed/skills.db: core-brain's own skills (global/skills) embedded and trained from zero on their
// search-questions.txt, the same way the gate in measure/ does. A new install copies it as its first
// skills.db (seedVectors in skill-vectors.mts), so it starts trained. `npm run build` runs this; without
// the meaning model the old seed is kept.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SKILLS_DIR, testHub } from "../measure/measure.mts";

process.env.CORE_BRAIN_MODELS_DIR ||= join(homedir(), ".config", "core-brain", "models");
const hub = await testHub(SKILLS_DIR);
try {
  const { SEED_FILE, trainNewQuestions, VECTORS_FILE } = await import("../skill-vectors.mts");
  await trainNewQuestions();
  if (!existsSync(VECTORS_FILE)) throw new Error("the training wrote no skills.db");
  copyFileSync(VECTORS_FILE, SEED_FILE);
  console.log(`skill seed written: ${SEED_FILE}`);
} catch (error) {
  console.warn(`skill seed NOT rebuilt, the old one is kept: ${(error as Error)?.message ?? error}`);
} finally {
  rmSync(hub, { recursive: true, force: true });
}
