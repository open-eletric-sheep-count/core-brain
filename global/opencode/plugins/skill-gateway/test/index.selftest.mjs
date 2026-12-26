// The index a search reads: a description written in YAML quotes is indexed without them, and a skill
// folder without SKILL.md is reported instead of silently left out.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const here = new URL("..", import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), "skill-index-"));
const skills = join(root, "skills");
const gateway = join(root, "gateway");
mkdirSync(gateway, { recursive: true });
copyFileSync(join(here, "skill-gateway.mts"), join(gateway, "skill-gateway.mts"));
writeFileSync(join(gateway, "config.json"), JSON.stringify({ sources: [skills] }));
const skill = (id, front) => {
  mkdirSync(join(skills, id), { recursive: true });
  if (front !== null) writeFileSync(join(skills, id, "SKILL.md"), `---\n${front}\n---\n\nBody.\n`);
};
skill("double", 'name: double\ndescription: "Turns video into web animations: keyframes and sprite sheets."');
skill("single", "name: single\ndescription: 'It''s quoted: with single quotes.'");
skill("plain", "name: plain\ndescription: Plain text without quotes.");
skill("missing", null);
writeFileSync(join(skills, "missing", "missing.md"), "---\nname: missing\ndescription: Wrong file name.\n---\n");

const run = spawnSync("node", [join(gateway, "skill-gateway.mts"), "build"], {
  env: { ...process.env, CORE_BRAIN_HOME: join(root, "hub") }, encoding: "utf8",
});
const index = JSON.parse(readFileSync(join(root, "hub", "skills-index.json"), "utf8")).skills;
const of = (id) => index.find((entry) => entry.id === id)?.description;
let failures = 0;
const check = (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
check("double-quoted description indexed without quotes", of("double") === "Turns video into web animations: keyframes and sprite sheets.");
check("single-quoted description indexed without quotes", of("single") === "It's quoted: with single quotes.");
check("plain description unchanged", of("plain") === "Plain text without quotes.");
check("folder without SKILL.md is not indexed", of("missing") === undefined);
check("folder without SKILL.md is reported", /skipped .*missing: no SKILL\.md/.test(run.stderr));
console.log(failures === 0 ? "index selftest: all passed" : `index selftest: ${failures} failed`);
rmSync(root, { recursive: true, force: true });
process.exit(failures === 0 ? 0 : 1);
