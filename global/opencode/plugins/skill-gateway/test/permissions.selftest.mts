// skill-gateway — a skill the agent may not load must not be found either.
//
// Runs against a temporary index (HOME points at a scratch folder) and a fake plugin context whose
// agent denies `skill *` and allows one skill, as an agent limited to a few skills is configured.
//   node test/permissions.selftest.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "skill-gateway-perm-"));
process.env.HOME = home;
const state = path.join(home, ".config", "core-brain");
process.env.CORE_BRAIN_HOME = state;
fs.mkdirSync(state, { recursive: true });
const skill = (id, description) => ({ id, name: id, description, path: `/skills/${id}/SKILL.md` });
fs.writeFileSync(
  path.join(state, "skills-index.json"),
  JSON.stringify({
    skills: [
      skill("dream", "Consolidate memory and design notes while the machine is idle"),
      skill("design-guard", "Keep a screen design from looking machine-generated"),
      skill("better-ui", "Polish the design of surfaces and icons"),
    ],
  }),
);

const { wildcardMatch, skillEffect } = await import("../skill-gateway.mts");
const plugin = (await import("../index.ts")).default;

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failures += 1;
}

// --- the matcher, as OpenCode's
check("* matches anything", wildcardMatch("design-guard", "*"));
check("a literal dot is literal", wildcardMatch("a.b", "a.b") && !wildcardMatch("axb", "a.b"));
check("a prefix pattern", wildcardMatch("core-brain-memory", "core-brain-*") && !wildcardMatch("dream", "core-brain-*"));

// --- the effect: last matching rule wins, no rule means ask
const limited = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "skill", resource: "*", effect: "deny" },
  { action: "skill", resource: "dream", effect: "allow" },
];
check("allowed skill is allow", skillEffect(limited, "dream") === "allow");
check("other skill is deny", skillEffect(limited, "design-guard") === "deny");
check("no rule is ask", skillEffect([], "design-guard") === "ask");
check("rules for other actions do not count", skillEffect([{ action: "edit", resource: "*", effect: "deny" }], "dream") === "ask");

// --- the tools, through the plugin, with a fake context
const tools = {};
const agents = {
  LIMITED: { permissions: limited },
  FREE: { permissions: [{ action: "*", resource: "*", effect: "allow" }] },
};
const sessions = {
  ses_open: { permissions: [] },
  ses_reopen: { permissions: [{ action: "skill", resource: "better-ui", effect: "allow" }] },
};
let agentReads = 0;
const ctx = {
  tool: { transform: async (edit) => edit({ add: (t) => { tools[t.name] = t; } }) },
  agent: {
    get: async ({ agentID }) => {
      agentReads += 1;
      if (agentID === "BROKEN") throw new Error("engine down");
      return { location: {}, data: agents[agentID] };
    },
  },
  session: { get: async ({ sessionID }) => ({ location: {}, data: sessions[sessionID] }) },
};
await plugin.setup(ctx);

const search = async (agent, sessionID, query = "design") =>
  (await tools.skills_search.execute({ query, limit: 10 }, { agent, sessionID })).content;
const load = async (agent, sessionID, id) =>
  (await tools.skills_load.execute({ skill: id }, { agent, sessionID })).content;

const limitedHits = await search("LIMITED", "ses_open");
check("search: the allowed skill is found", limitedHits.includes("dream"), limitedHits);
check("search: a denied skill is not found", !limitedHits.includes("design-guard") && !limitedHits.includes("better-ui"), limitedHits);
check("search: a denied skill's path is not shown", !limitedHits.includes("/skills/design-guard/"), limitedHits);

const freeHits = await search("FREE", "ses_open");
check("search: an agent without limits still sees all", ["dream", "design-guard", "better-ui"].every((id) => freeHits.includes(id)), freeHits);

const oneHit = (await tools.skills_search.execute({ query: "design", limit: 1 }, { agent: "LIMITED", sessionID: "ses_open" })).content;
check("search: a hidden skill does not take a visible one's place under the limit", oneHit.startsWith("dream"), oneHit);

const loadDenied = await load("LIMITED", "ses_open", "design-guard");
check("load: a denied skill answers as if it did not exist", loadDenied.startsWith('no skill called "design-guard"'), loadDenied);
check("load: and does not reveal its path", !loadDenied.includes("/skills/"), loadDenied);
const loadAllowed = await load("LIMITED", "ses_open", "dream");
check("load: the allowed skill answers with its path", loadAllowed.includes("/skills/dream/SKILL.md"), loadAllowed);

const reopened = await search("LIMITED", "ses_reopen");
check("session rules count after the agent's (a session allow wins)", reopened.includes("better-ui") && !reopened.includes("design-guard"), reopened);

const broken = await search("BROKEN", "ses_open");
check("unreadable rules: the search still answers (falls back, the skill tool still enforces)", broken.includes("dream"), broken);
check("the agent's rules are read on every call (a reinstall applies without a restart)", agentReads >= 6, String(agentReads));

fs.rmSync(home, { recursive: true, force: true });
console.log(failures === 0 ? "SKILL-GATEWAY PERMISSIONS OK" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
