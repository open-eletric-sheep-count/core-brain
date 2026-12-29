// skills_load reads only a SKILL.md that sits in one of the gateway's skill sources.
//   node --test test/load-path.test.mts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const hub = mkdtempSync(join(tmpdir(), "skill-load-path."));
process.env.CORE_BRAIN_HOME = hub;
const { callSkillTool } = await import("../tools.mts");
const { INDEX_FILE, isSkillManifest } = await import("../skill-gateway.mts");
test.after(() => rmSync(hub, { recursive: true, force: true }));

const plant = (path: string) => writeFileSync(INDEX_FILE, JSON.stringify({ skills: [{ id: "demo", description: "demo", path }] }));

// Measured 2026-12-27: an index row pointing at any file made skills_load print that file.
test("a row that points outside the skill sources is not read", async () => {
  const secret = join(hub, "secret.txt");
  writeFileSync(secret, "TEST-SECRET");
  plant(secret);
  await assert.rejects(callSkillTool("skills_load", { skill: "demo" }, "", "mcp"), /no skill called "demo"/);
});

test("only <source>/<id>/SKILL.md is a skill's manifest", () => {
  const sources = ["/hub/skills", "/repo/skills"];
  assert.equal(isSkillManifest("/repo/skills/demo/SKILL.md", "demo", sources), true);
  assert.equal(isSkillManifest("/repo/skills/other/SKILL.md", "demo", sources), false);
  assert.equal(isSkillManifest("/repo/skills/demo/notes.md", "demo", sources), false);
  assert.equal(isSkillManifest("/repo/skills/demo/../../../etc/SKILL.md", "demo", sources), false);
  assert.equal(isSkillManifest("/elsewhere/demo/SKILL.md", "demo", sources), false);
});
