// The skill tools as plain functions, for any host: the core-brain MCP server offers them to every CLI.
// The index and the scoring stay in `skill-gateway.mts`; this file holds what an agent asks for.
//
// The caller is optional, because a generic MCP client does not say who it is. A skill the config keeps
// for named agents is therefore hidden from a caller without a name, instead of shown to everybody.

import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { INDEX_FILE, isSkillManifest, logSkillLoad, logSkillSearch, type Skill } from "./skill-gateway.mts";
import { searchSkills } from "./skill-vectors.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const GATEWAY = join(HERE, "skill-gateway.mts");
const run = promisify(execFile);

/** What a client needs to know before it looks at any tool; an MCP server sends it as `instructions`. */
export const INSTRUCTIONS =
  "The USER keeps a library of skills (tested instructions for specific tasks) that is NOT in your skill list. " +
  "Before starting a task that may have one, call skills_search with one to three English words; " +
  "if a result fits, call skills_load and follow what it returns.";

const HELP = `Skills — find the instructions that fit a task, without loading every description.

  skills_search { query, limit? }  ranked skills for a query, best first
  skills_load   { skill }          the full instructions of one skill, and the folder they refer to
                                   (the notice and the skill \`skill-onboarding\` say when)
  skills_help   {}                 this text

Write the query in ENGLISH, as you would describe the task: "extract text from a pdf", "send an email".
One to three words usually beat a sentence. \`limit\` defaults to 5.

Some skills were written for OpenCode. Where one names a tool you do not have, use your equivalent; if
there is none, tell the USER instead of improvising.

The index is local, built from the folders in the plugin's \`config.json\`, and refreshed by a search when
it is older than \`intervalSeconds\`: a new skill needs no restart.`;

export const SKILL_TOOLS = [
  {
    name: "skills_search",
    description: "Find the USER's skill that fits a task. Run skills_help for details.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What the task needs, in English." },
        limit: { type: "integer", minimum: 1, description: "How many results. Default 5." },
      },
      required: ["query"],
    },
  },
  {
    name: "skills_load",
    description: "The full instructions of one skill. Run skills_help for details.",
    inputSchema: {
      type: "object",
      properties: { skill: { type: "string", description: "The skill id, as skills_search shows it." } },
      required: ["skill"],
    },
  },
  {
    name: "skills_help",
    description: "How to find and use the USER's skills.",
    inputSchema: { type: "object", properties: {} },
  },
];

interface Config {
  intervalSeconds?: number;
  skills?: Record<string, { agents?: string[] }>;
}

/** Read on every call: an edited config counts at once, without restarting the server. */
function config(): Config {
  try {
    return JSON.parse(readFileSync(join(HERE, "config.json"), "utf8"));
  } catch {
    return {};
  }
}

/** Whether the config lets this caller see a skill; a skill absent from the map belongs to everyone. */
function allowed(id: string, agent: string, rules: Config): boolean {
  const agents = rules.skills?.[id]?.agents;
  if (!Array.isArray(agents) || agents.length === 0) return true;
  return agents.some((name) => String(name).toUpperCase() === agent.toUpperCase());
}

/** What this caller may see, read from the config now: the same rule `skills_search` applies. */
export function visibleTo(agent: string): (id: string) => boolean {
  const rules = config();
  return (id) => allowed(id, agent, rules);
}

let building: Promise<void> | null = null;

/** Rebuilds an old or missing index; a failure keeps the one that exists. Calls in parallel share one build. */
async function refresh(intervalSeconds: number): Promise<void> {
  const age = existsSync(INDEX_FILE) ? Date.now() - statSync(INDEX_FILE).mtimeMs : Infinity;
  if (age < intervalSeconds * 1000) return;
  building ??= run(process.execPath, [GATEWAY, "build"], { timeout: 20_000 })
    .then(() => {}, (error) => console.error(`[skill-gateway] index not rebuilt: ${error?.message ?? error}`))
    .finally(() => { building = null; });
  await building;
}

/** Runs one skill tool and returns its text; `null` when the name is not one of them. `client` names the caller in the search log. */
export async function callSkillTool(name: string, args: Record<string, unknown>, agent = "", client = "mcp"): Promise<string | null> {
  if (name === "skills_help") return HELP;
  if (name !== "skills_search" && name !== "skills_load") return null;

  // A client may call before it has read the schema, and guess the parameter: the answer names it.
  const wanted = name === "skills_search" ? "query" : "skill";
  if (typeof args[wanted] !== "string" || args[wanted].trim() === "") {
    throw new Error(`${name} needs "${wanted}" (string) — it received: ${Object.keys(args).join(", ") || "nothing"}`);
  }

  const rules = config();
  await refresh(rules.intervalSeconds ?? 30);
  if (!existsSync(INDEX_FILE)) throw new Error("there is no skill index and it could not be built — tell the USER");

  if (name === "skills_search") {
    const query = String(args.query);
    const limit = Number.isInteger(args.limit) && Number(args.limit) > 0 ? Number(args.limit) : 5;
    const found = await searchSkills(query, limit, (id) => allowed(id, agent, rules));
    logSkillSearch({ client, query, hits: found });
    if (found.length === 0) return `nothing matches "${query}" — try other English words, or go on without a skill`;
    return found.map(({ skill }) => `${skill.id}\n  ${skill.description}`).join("\n\n");
  }

  const id = String(args.skill);
  const skills: Skill[] = JSON.parse(readFileSync(INDEX_FILE, "utf8")).skills ?? [];
  const skill = skills.find((row) => row.id === id && isSkillManifest(String(row.path), id));
  // Claude Code's loads are logged by its PostToolUse hook (skill-usage), which knows the session.
  if (client !== "claude") logSkillLoad({ client, skill: id, via: "skills_load", found: Boolean(skill && allowed(id, agent, rules)) });
  // A hidden skill answers like one that does not exist: the answer must not confirm that it is there.
  if (!skill || !allowed(id, agent, rules)) throw new Error(`no skill called "${id}" — use an id that skills_search shows`);
  return `Skill folder: ${dirname(skill.path)} (relative paths below start there)\n\n${readFileSync(skill.path, "utf8")}`;
}
