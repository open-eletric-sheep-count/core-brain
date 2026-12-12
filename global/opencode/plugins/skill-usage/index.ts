// skill-usage — OpenCode V2 plugin.
//
// Why it exists (USER, 2026-12-11): he has more than fifty skills and wants to delete the ones he
// never uses. Every tool he could install for that was refused — too few stars, prompt-injection and
// supply-chain risk — and the two he tried gave false numbers: «installed» was the SKILL.md mtime,
// which the sync rewrites, and the usage was reconstructed from opencode.db, which does not hold
// every call.
//
// So the usage is recorded AT THE SOURCE: one line every time the `skill` tool runs, and the first
// time a skill is ever seen, which is the only honest «installed on» this machine can know.
//
// No network, no dependency, no database: a JSONL file the USER can read with `cat`.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const STATE_DIR = join(homedir(), ".local", "state", "opencode");
const USAGE_FILE = join(STATE_DIR, "skill-usage.jsonl");
const FIRST_SEEN_FILE = join(STATE_DIR, "skill-first-seen.json");
const SKILLS_DIR = join(homedir(), ".config", "opencode", "skills");
/** The switch lives in the plugin's own folder, beside the code it turns on and off. */
const CONFIG_FILE = join(
  homedir(), ".config", "opencode", "plugins", "skill-usage", "config.json",
);

/**
 * Whether the USER wants the diary. ON by default (his suggestion, 2026-12-12): knowing what is used
 * is what lets him delete what is not. Only an explicit `false` turns it off — a missing or broken
 * config never silences it, because a diary that stops without saying so is worse than none.
 */
function enabled(): boolean {
  try {
    if (!existsSync(CONFIG_FILE)) return true;
    const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    return config.enabled !== false;
  } catch {
    return true;
  }
}

interface ToolEvent {
  tool?: string;
  input?: unknown;
  sessionID?: string;
}

interface PluginContext {
  tool?: {
    hook: (name: string, callback: (event: ToolEvent) => unknown) => Promise<unknown>;
  };
}

/** The skill id a call names, whatever key the engine used. */
function skillName(input: unknown): string {
  if (input === null || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of ["name", "id", "skill", "skillId"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

function ensureState(): void {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
}

/** Remember the first day each skill was seen. Written once per skill, never rewritten. */
function rememberFirstSeen(): void {
  try {
    ensureState();
    const known: Record<string, string> = existsSync(FIRST_SEEN_FILE)
      ? JSON.parse(readFileSync(FIRST_SEEN_FILE, "utf8"))
      : {};
    if (!existsSync(SKILLS_DIR)) return;
    const today = new Date().toISOString().slice(0, 10);
    let changed = false;
    for (const entry of readdirSync(SKILLS_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (known[entry.name] !== undefined) continue;
      known[entry.name] = today;
      changed = true;
    }
    if (changed) writeFileSync(FIRST_SEEN_FILE, JSON.stringify(known, null, 1));
  } catch {
    // A state file that cannot be read or written never blocks a skill from loading.
  }
}

function record(skill: string, session: string): void {
  try {
    ensureState();
    const line = JSON.stringify({ at: new Date().toISOString(), session, skill });
    appendFileSync(USAGE_FILE, line + "\n");
  } catch {
    // Same rule: the record is a diary, never a gate.
  }
}

/**
 * Whether an agent should be reminded that skills are searchable.
 *
 * The USER's design (2026-12-12): any action that is not using a skill restarts a clock; thirty minutes
 * without a search or a load means the session may have drifted away from knowing the gateway exists.
 * Only ACTIVE sessions are reminded — waking a session that has been idle for hours is noise.
 *
 * Pure and exported so the rule can be tested without waiting half an hour.
 */
export function shouldRemind(
  state: { lastActivity: number; lastSkillUse: number; lastReminder: number },
  now: number,
  options: { afterMinutes: number; activeMinutes: number },
): boolean {
  const after = options.afterMinutes * 60_000;
  const active = options.activeMinutes * 60_000;
  if (now - state.lastActivity > active) return false;
  if (now - state.lastSkillUse < after) return false;
  if (now - state.lastReminder < after) return false;
  return true;
}

const REMINDER_TEXT =
  "[skill-usage] Skills are searchable — call skills_search before loading one; it returns the name, the description and the path.";

export default {
  id: "opencode-skill-usage",

  async setup(ctx: PluginContext): Promise<() => void> {
    if (!enabled()) return () => {};

    // First-seen is taken when the plugin loads, before any call: a skill that is never used still
    // gets its date, which is what makes «never used» answerable later.
    rememberFirstSeen();

    const clocks = new Map<string, { lastActivity: number; lastSkillUse: number; lastReminder: number }>();
    const clockFor = (session: string) => {
      const found = clocks.get(session);
      if (found) return found;
      const fresh = { lastActivity: Date.now(), lastSkillUse: Date.now(), lastReminder: 0 };
      clocks.set(session, fresh);
      return fresh;
    };

    if (ctx.tool?.hook !== undefined) {
      await ctx.tool.hook("execute.before", async (event) => {
        try {
          const session = event.sessionID ?? "";
          if (session.length === 0) return;
          const clock = clockFor(session);
          clock.lastActivity = Date.now();
          if ((event.tool ?? "") === "skill") {
            const skill = skillName(event.input);
            if (skill.length > 0) record(skill, session);
            clock.lastSkillUse = Date.now();
          }
        } catch {
          // Never throw into the tool call: a diary that breaks the work is worse than no diary.
        }
      });
    }

    // One timer for the whole machine, not one per session: it only reads the clocks.
    const options = { afterMinutes: 30, activeMinutes: 10 };
    const timer = setInterval(() => {
      const synthetic = ctx.session?.synthetic;
      if (typeof synthetic !== "function") return;
      const now = Date.now();
      for (const [session, clock] of clocks) {
        if (!shouldRemind(clock, now, options)) continue;
        clock.lastReminder = now;
        void synthetic({
          sessionID: session,
          resume: false,
          metadata: { source: "skill-usage", kind: "reminder" },
          text: REMINDER_TEXT,
        }).catch(() => {});
      }
    }, 60_000);
    // The host may live for days; the timer must not keep the process alive on its own.
    if (typeof timer.unref === "function") timer.unref();

    return () => clearInterval(timer);
  },
};
