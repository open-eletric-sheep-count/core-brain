// skill-gateway — the passive suggestion never names a skill the agent may not load (review 2026-12-29).
//
// A scratch core-brain home with Labs on, a floor every skill reaches and two skills; a fake OpenCode
// context whose agent denies one of them. The real embedding model is used, read from its usual folder.
//   node --experimental-strip-types test/passive-visible.selftest.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "skill-gateway-passive-"));
process.env.CORE_BRAIN_HOME = home;
process.env.CORE_BRAIN_OFFLINE = "1";
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ labs: true, passiveSkillMinSimilarity: 0.01 }));
const skill = (id: string, description: string) => ({ id, name: id, description, path: `/skills/${id}/SKILL.md` });
fs.writeFileSync(
  path.join(home, "skills-index.json"),
  JSON.stringify({
    skills: [
      skill("open-notes", "Write meeting notes into a tidy document"),
      skill("secret-notes", "Write private notes into a locked document"),
    ],
  }),
);

const { warmPassiveSearch } = await import("../passive.mts");
const plugin = (await import("../index.ts")).default;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failures += 1;
}

const hooks = new Map<string, (event: unknown) => Promise<void>>();
const denySecret = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "skill", resource: "secret-notes", effect: "deny" },
];
await plugin.setup({
  session: {
    hook: async (name: string, handler: (event: unknown) => Promise<void>) => (hooks.set(name, handler), { dispose() {} }),
    get: async () => ({ agent: "WRITER" }),
  },
  agent: { get: async ({ agentID }: { agentID: string }) => ({ permissions: agentID === "WRITER" ? denySecret : [] }) },
} as never);

async function suggestionFor(text: string): Promise<string> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    await hooks.get("prompt")!({ sessionID: "ses_1", prompt: { text } });
    const system: Array<{ text: string }> = [];
    await hooks.get("context")!({ sessionID: "ses_1", system });
    const block = system.map((part) => part.text).join("\n");
    if (block.includes("[skill-suggest]")) return block;
    await new Promise((wait) => setTimeout(wait, 500));
  }
  return "";
}

warmPassiveSearch();
const block = await suggestionFor("write some notes into a document");
check("the suggestion arrives", block.includes("[skill-suggest]"), block);
check("an allowed skill is suggested", block.includes("open-notes"), block);
check("a skill the agent's permissions deny is never suggested", !block.includes("secret-notes"), block);

fs.rmSync(home, { recursive: true, force: true });
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
