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

import { existsSync, readFileSync, statSync } from "node:fs";
import { findSkills, INDEX_FILE, logMessage, logSkillLoad, logSkillSearch, skillEffect } from "./skill-gateway.mts";
import { searchSkills } from "./skill-vectors.mts";
import { passiveSuggestion, SUGGESTION_MARKER, warmPassiveSearch } from "./passive.mts";
import { NOTICE_MARKER, onboardingNotice } from "./skill-onboarding.mts";
import { UPDATE_MARKER, updateNotice } from "../core-brain/update-check.mts";
import { KEY_CHANGE_MARKER, keyChangeNotice } from "../core-brain/key-change.mts";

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
so no watcher lives here. The file is \`~/.config/core-brain/skills-index.json\` (\`$CORE_BRAIN_HOME\` when set); the synonyms taken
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

interface SessionHookEvent {
  readonly sessionID?: unknown;
  readonly prompt?: unknown;
  readonly system?: unknown;
}

interface ToolContextLike {
  tool?: {
    transform: (editor: (tools: {
      add: (tool: unknown) => void;
    }) => void) => Promise<unknown>;
  };
  agent?: { get?: (input: { agentID: string }) => Promise<unknown> };
  session?: {
    get?: (input: { sessionID: string }) => Promise<unknown>;
    hook?: (name: string, handler: (event: SessionHookEvent) => Promise<void>) => Promise<{ dispose?: () => unknown }>;
  };
  skill?: {
    transform: (editor: (skills: {
      list: () => readonly { id: string }[];
      add: (skill: unknown) => void;
      update: (id: string, update: (skill: { description?: string }) => void) => void;
      remove: (id: string) => void;
    }) => void) => Promise<unknown>;
    reload?: () => Promise<void>;
  };

}


/**
 * The skills the plugin offers to the model, read from the index the scheduler keeps current.
 *
 * The point (USER, 2026-12-14): one place configures the list. The native discovery reads the `skills`
 * paths in `opencode.json`; this transform puts the SAME skills in front of the model from the index,
 * so the plugin can add, update or filter without a second list to keep in step. Every entry carries
 * the SKILL.md body, so the `skill` tool loads it without reading the file again.
 */
function offeredSkills(): { id: string; name: string; description: string; path: string; content: string }[] {
  try {
    const parsed = JSON.parse(readFileSync(INDEX_FILE, "utf8"));
    const rows = (parsed.skills ?? []) as { id: string; name: string; description: string; path: string }[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name || row.id,
      description: row.description ?? "",
      path: row.path,
      content: existsSync(row.path) ? readFileSync(row.path, "utf8") : "",
    }));
  } catch {
    return [];
  }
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
    // The list itself, supplied by the plugin from its own index (one place instead of two).
    if (ctx.skill?.transform !== undefined) {
      // The index is read INSIDE the transform, not once at setup: a reload re-runs this closure, and a
      // list captured at startup would be put back unchanged (measured 2026-12-16: a new skill never
      // reached the model list after the index was rebuilt). Added ids are remembered so a skill removed
      // from its folder also leaves the list.
      const added = new Set<string>();
      await ctx.skill.transform((editor) => {
        const skills = offeredSkills();
        const known = new Set(editor.list().map((row) => String(row.id)));
        const wanted = new Set(skills.map((skill) => skill.id));
        for (const id of [...added]) {
          if (!wanted.has(id)) {
            editor.remove(id);
            added.delete(id);
          }
        }
        for (const skill of skills) {
          if (known.has(skill.id)) {
            editor.update(skill.id, (row) => {
              row.description = skill.description;
            });
          } else {
            editor.add(skill);
            added.add(skill.id);
          }
        }
      });
    }

    if (ctx.tool?.transform === undefined) {
      const disposers = await registerMessageHooks(ctx);
      return () => disposers.forEach((dispose) => dispose());
    }

    // The index is rebuilt every 30 seconds by the crontab; a skill added to a folder must reach the
    // model list without restarting OpenCode (USER, 2026-12-14: «uma skill nova nunca entra na lista»).
    // A small timer compares the index file's stamp and reloads the skill domain when it moved.
    let lastStamp = "";
    try {
      lastStamp = existsSync(INDEX_FILE) ? String(statSync(INDEX_FILE).mtimeMs) : "";
    } catch {
      lastStamp = "";
    }
    const watcher = setInterval(async () => {
      try {
        if (!existsSync(INDEX_FILE)) return;
        const stamp = String(statSync(INDEX_FILE).mtimeMs);
        if (stamp === lastStamp) return;
        lastStamp = stamp;
        if (ctx.skill?.reload !== undefined) await ctx.skill.reload();
      } catch {
        // a reload that fails is retried at the next tick
      }
    }, 30_000);
    if (typeof watcher.unref === "function") watcher.unref();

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
          const found = await searchSkills(input?.query ?? "", input?.limit ?? 5, visible);
          logSkillSearch({ client: "opencode", session: context?.sessionID, query: input?.query ?? "", hits: found });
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
          logSkillLoad({ client: "opencode", session: context?.sessionID, skill: id, via: "skills_load", found: Boolean(skill && visible(skill.id)) });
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

    const disposers = await registerMessageHooks(ctx);
    return () => {
      for (const dispose of disposers) void Promise.resolve(dispose()).catch(() => {});
    };
  },
};

/** Whether the session was opened by another agent (a subagent), read from its `parentID`. */
async function isSubagentSession(ctx: ToolContextLike, session: string): Promise<boolean> {
  try {
    const info = (await ctx.session?.get?.({ sessionID: session })) as { parentID?: unknown } | undefined;
    return Boolean(info?.parentID);
  } catch {
    return false;
  }
}

/** The agent a session runs as; "" when OpenCode does not say, which hides the skills kept for named agents. */
async function sessionAgent(ctx: ToolContextLike, session: string): Promise<string> {
  try {
    const info = (await ctx.session?.get?.({ sessionID: session })) as { agent?: unknown; data?: { agent?: unknown } } | undefined;
    const agent = info?.agent ?? info?.data?.agent;
    return typeof agent === "string" ? agent : "";
  } catch {
    return "";
  }
}

/**
 * Every message in OpenCode: the `prompt` hook logs it (always) and works out the passive
 * suggestion (Labs only); the `context` hook that follows puts the suggestion in the system parts,
 * replacing the last one.
 */
async function registerMessageHooks(ctx: ToolContextLike): Promise<Array<() => unknown>> {
  if (typeof ctx.session?.hook !== "function") return [];
  warmPassiveSearch();
  const pending = new Map<string, string>();
  const onPrompt = async (event: SessionHookEvent) => {
    const session = typeof event?.sessionID === "string" ? event.sessionID : "";
    const text = (event?.prompt as { text?: unknown } | undefined)?.text;
    if (!session || typeof text !== "string") return;
    const subagent = await isSubagentSession(ctx, session);
    logMessage({ client: "opencode", session, ...(subagent ? { subagent: true } : {}) });
    const visible = await visibleFor(ctx, { sessionID: session, agent: await sessionAgent(ctx, session) });
    const parts = [
      await passiveSuggestion({ text, client: "opencode", session, visible }),
      onboardingNotice({ session, main: !subagent }),
      updateNotice({ session, main: !subagent }),
      keyChangeNotice({ session, main: !subagent, client: "opencode" }),
    ];
    pending.set(session, parts.filter(Boolean).join("\n\n"));
  };
  const onContext = async (event: SessionHookEvent) => {
    const session = typeof event?.sessionID === "string" ? event.sessionID : "";
    const system = event?.system;
    if (!session || !Array.isArray(system) || !pending.has(session)) return;
    const block = pending.get(session) ?? "";
    pending.delete(session);
    for (const marker of [SUGGESTION_MARKER, NOTICE_MARKER, UPDATE_MARKER, KEY_CHANGE_MARKER]) {
      const at = system.findIndex((part) => String((part as { text?: unknown })?.text ?? "").startsWith(marker));
      if (at !== -1) system.splice(at, 1);
    }
    if (block) system.push({ type: "text", text: block });
  };
  const disposers: Array<() => unknown> = [];
  for (const [name, handler] of [["prompt", onPrompt], ["context", onContext]] as const) {
    try {
      const registration = await ctx.session.hook.call(ctx.session, name, async (event) => {
        try {
          await handler(event);
        } catch (error) {
          console.error(`[skill-passive] ${name} hook failed: ${(error as Error)?.message ?? error}`);
        }
      });
      disposers.push(() => registration?.dispose?.());
    } catch (error) {
      console.error(`[skill-passive] ${name} hook not registered: ${(error as Error)?.message ?? error}`);
    }
  }
  return disposers;
}
