// skill-gateway — OpenCode V2 plugin: the search as a TOOL, not only a command.
//
// The index and the scoring live in `skill-gateway.mts` beside this file (one job each); this plugin
// only puts them in front of an agent as tools, with the house rules (see the `opencode-plugin` skill):
// short descriptions that point at help, and help that carries the detail so a session is not paying
// for documentation it did not ask for.
//
// Registration uses the promise flavour of the plugin API — `ctx.tool.transform(editor => editor.add(..))`
// — where `execute` returns a plain Promise. That path is documented in
// `OpenCode/opencode/packages/plugin/src/promise/tool.ts` but had not been exercised in this house
// before this file; the first session that calls `skills_search` proves it.

import { findSkills, skillEffect } from "./skill-gateway.mts";

const VERSION = "1.1.0";

/** The plugin's own config, read once: the sources, and who may see which skill. */
let CONFIG: { skills?: Record<string, { agents?: string[] }> } = {};
try {
  const file = new URL("config.json", import.meta.url);
  CONFIG = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(file, "utf8")));
} catch {
  CONFIG = {};
}

/**
 * Whether an agent may see a skill.
 *
 * Shape the USER asked for (2026-12-12): in the config there is `skills`; inside a skill there is
 * `agents`; and only those agents see it. **A skill absent from that map belongs to everyone** — the
 * restriction is opt-in, so a fresh install restricts nothing and nobody is blocked by omission.
 */
function allowedFor(skillId: string, agent: string): boolean {
  const entry = CONFIG.skills?.[skillId];
  if (!entry || !Array.isArray(entry.agents) || entry.agents.length === 0) return true;
  const who = String(agent ?? "").toUpperCase();
  return entry.agents.some((name) => String(name).toUpperCase() === who);
}

const HELP = `skill-gateway ${VERSION} — find the skill that fits a task, without loading every description.

Tools
  skills_search  { query, limit? }  ranked skills for a query, best first
  skills_load    { skill }          the path and the opening of one skill
  skills_help    { topic? }         this text, or the detail of one topic

Detail
  help skills_search   what the ranking rewards, and how to phrase a query
  help skills_load     what it returns and why the skill tool still loads the body
  help index           where the index comes from, and how it stays current

The query is written in ENGLISH: the skill descriptions are English, and the search is built for
English words. A Portuguese question matches less — not because it is refused, but because the two
vocabularies do not overlap.`;

const TOPICS: Record<string, string> = {
  skills_search: `skills_search { query, limit? }

Scores by meaning without a model: the whole query as a phrase counts most, a term in the skill NAME
next, a term in its DESCRIPTION after that; a near-miss by trigram counts a little, and synonyms taken
from the system thesaurus extend the reach.

Phrase it as you would describe the task, in English: "work with design", "extract text from a pdf",
"send an email". One to three words usually beat a sentence. \`limit\` defaults to 5.

Each hit gives the three things you need to decide: the skill's **name**, the **description** of what
it does — the same description the skill list used to hand you — and the **path** of its SKILL.md.
The description is not truncated.`,
  skills_load: `skills_load { skill }

Returns the skill's id, its path, and the opening of its SKILL.md — enough to decide whether it is the
right one. It does NOT load the skill into the context: that is the skill tool's job, and it stays
the only way a skill's rules reach a session.`,
  index: `index

Built from the folders in \`config.json\` (\`sources\`, first folder wins) and refreshed by the
\`crontab\` plugin — a \`type: "script"\` schedule runs \`node skill-gateway.mts build\` every 30 seconds,
so no watcher lives here. The file is \`~/.local/state/opencode/skills-index.json\`; the synonyms taken
from the system thesaurus sit beside it, in \`skills-synonyms.json\`.

Nothing leaves the machine, and the index is never shipped: it is derived from the skills that exist.`,
};

function text(body: string) {
  return { content: body };
}

/** One skill by id, from the same index the search uses. */
function loadSkill(id: string) {
  const found = findSkills(id, 100).find((row) => row.skill.id === id);
  if (found) return found.skill;
  return undefined;
}

interface ToolContextLike {
  tool?: {
    transform: (editor: (tools: {
      add: (tool: unknown) => void;
    }) => void) => Promise<unknown>;
  };
  agent?: { get?: (input: { agentID: string }) => Promise<unknown> };
  session?: { get?: (input: { sessionID: string }) => Promise<unknown> };
}

/** What a tool call tells about its caller. */
interface CallContext {
  agent?: string;
  sessionID?: string;
}

/** The `permissions` of an API answer, whether it came wrapped (`{ data }`) or bare. */
function permissionsOf(answer: unknown): unknown[] {
  const value = (answer as { data?: unknown } | undefined)?.data ?? answer;
  const rules = (value as { permissions?: unknown } | undefined)?.permissions;
  return Array.isArray(rules) ? rules : [];
}

/**
 * Which skills the caller may see. A skill must pass BOTH gates:
 *
 * 1. OpenCode's own permissions — the agent's rules, then the session's, for `action: "skill"`. A skill
 *    they DENY is hidden: an agent must not find, nor learn the path of, a skill it is not allowed to
 *    load (USER, 2026-12-14). "ask" stays visible, because it can be approved.
 * 2. The plugin's own `skills.<id>.agents` map (focus, see `allowedFor`).
 *
 * If the rules cannot be read the first gate is skipped and the reason logged: the skill tool still
 * enforces the permission when a skill is loaded, so the search degrades to what it showed before.
 */
async function visibleFor(ctx: ToolContextLike, call: CallContext | undefined): Promise<(id: string) => boolean> {
  const agent = String(call?.agent ?? "");
  let rules: unknown[] | null = null;
  try {
    const agentRules = agent && ctx.agent?.get ? permissionsOf(await ctx.agent.get({ agentID: agent })) : [];
    const sessionRules = call?.sessionID && ctx.session?.get
      ? permissionsOf(await ctx.session.get({ sessionID: call.sessionID }))
      : [];
    rules = [...agentRules, ...sessionRules];
    if (rules.length === 0) rules = null;
  } catch (error) {
    console.error(`[skill-gateway] permissions of agent "${agent}" unreadable: ${String((error as Error)?.message ?? error)}`);
    rules = null;
  }
  return (id: string) => allowedFor(id, agent) && (rules === null || skillEffect(rules, id) !== "deny");
}

export default {
  id: "opencode-skill-gateway",

  async setup(ctx: ToolContextLike): Promise<() => void> {
    if (ctx.tool?.transform === undefined) return () => {};

    await ctx.tool.transform((tools) => {
      tools.add({
        name: "skills_search",
        description: "Find the skill that fits a task. Run help for details.",
        input: {
          type: "object",
          properties: {
            query: { type: "string", description: "What the task needs, in English." },
            limit: { type: "number", description: "How many hits. Default 10." },
          },
          required: ["query"],
        },
        execute: async (input: { query?: string; limit?: number }, context?: CallContext) => {
          const visible = await visibleFor(ctx, context);
          const found = findSkills(input?.query ?? "", input?.limit ?? 5, visible);
          if (found.length === 0) return text(`nothing matches "${input?.query ?? ""}" — run help index`);
          // Name, description and path — the same description the agent used to receive straight from
          // the skill list, now only for the ones that fit, plus where the file lives (USER, 2026-12-12).
          return text(
            found
              .map(
                ({ skill }) =>
                  `${skill.id}\n  ${skill.description}\n  ${skill.path}`,
              )
              .join("\n\n"),
          );
        },
      });

      tools.add({
        name: "skills_load",
        description: "Path and opening of one skill. Run help for details.",
        input: {
          type: "object",
          properties: { skill: { type: "string", description: "The skill id, as skills_search shows it." } },
          required: ["skill"],
        },
        execute: async (input: { skill?: string }, context?: CallContext) => {
          const id = String(input?.skill ?? "");
          // Same gates as the search. A skill this agent may not see answers exactly like one that does
          // not exist: the answer must not confirm that it is there, nor where.
          const visible = await visibleFor(ctx, context);
          const skill = loadSkill(id);
          if (!skill || !visible(skill.id)) return text(`no skill called "${id}" — run help index`);
          return text(`${skill.id}\n${skill.path}\n\n${skill.description}`);
        },
      });

      tools.add({
        name: "skills_help",
        description: "How to use skill-gateway. Run it alone or with a topic.",
        input: {
          type: "object",
          properties: { topic: { type: "string", description: "skills_search · skills_load · index" } },
        },
        execute: async (input: { topic?: string }) => {
          const topic = String(input?.topic ?? "").trim();
          if (topic.length === 0) return text(HELP);
          return text(TOPICS[topic] ?? `${HELP}\n\n(no topic called "${topic}")`);
        },
      });
    });

    return () => {};
  },
};
