// `npm run build`: raises the patch version in package.json (1.3.0 -> 1.3.1) and writes the same number
// to the plugin's VERSION file, the copy the installers put in the home. package.json is the single
// source; VERSION is never edited by hand. It also rebuilds the skill seed (skill-gateway/seed/skills.db),
// the trained vectors of core-brain's own skills that a new install starts from.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = join(ROOT, "package.json");
const SEED_BUILDER = join(ROOT, "global", "opencode", "plugins", "skill-gateway", "seed", "build-seed.mts");
export const VERSION_FILE = join(ROOT, "global", "opencode", "plugins", "core-brain", "VERSION");

export function nextPatch(version) {
  const [major, minor, patch] = String(version).split(".").map(Number);
  if (![major, minor, patch].every(Number.isInteger)) throw new Error(`not a version: ${version}`);
  return `${major}.${minor}.${patch + 1}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(readFileSync(PACKAGE, "utf8"));
  const version = nextPatch(pkg.version);
  writeFileSync(PACKAGE, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`);
  writeFileSync(VERSION_FILE, `${version}\n`);
  console.log(`core-brain ${version}`);
  spawnSync(process.execPath, [SEED_BUILDER], { stdio: "inherit" });
}
