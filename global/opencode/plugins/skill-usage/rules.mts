// What skill-usage decides, for any host: the diary of used skills, and when to remind a session that
// skills are searchable. The OpenCode plugin (`index.ts`) and the core-brain MCP server, which Claude
// Code calls after every tool, both use this file; each keeps only how it hears and how it speaks.

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { labsEnabled } from "../core-brain/labs.mts";
import { DEFAULT_SKILLS_DIR, INDEX_FILE, logSkillLoad } from "../skill-gateway/skill-gateway.mts";

export const STATE_DIR = join(homedir(), ".local", "state", "opencode");
/** The switch lives in the plugin's own folder, beside the code it turns on and off. */
const CONFIG_FILE = join(dirname(fileURLToPath(import.meta.url)), "config.json");

/**
 * The skills that exist: the gateway's index first, the folder second. The skills live in the
 * repositories, not in one folder of the home, so the folder alone answers «none» (2026-12-24).
 */
export function knownSkills(skillsDir: string = DEFAULT_SKILLS_DIR): string[] {
  try {
    if (existsSync(INDEX_FILE)) {
      const index = JSON.parse(readFileSync(INDEX_FILE, "utf8"));
      const ids = (index.skills ?? []).map((skill: { id?: string }) => skill.id).filter(Boolean);
      if (ids.length > 0) return ids;
    }
  } catch {
    // fall through to the folder
  }
  if (!existsSync(skillsDir)) return [];
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

export const REMINDER_TEXT = "[skill-usage] Skills are searchable — call skills_search before loading one.";
export const REMINDER_OPTIONS = { afterMinutes: 30, activeMinutes: 10 };

/** With Labs on, the passive search suggests skills by subject, so the timed reminder stays quiet (USER, 2026-12-24). */
export function timedReminderOn(): boolean {
  return !labsEnabled();
}

/**
 * Whether the USER wants the diary. ON by default (his suggestion, 2026-12-12): knowing what is used
 * is what lets him delete what is not. Only an explicit `false` turns it off — a missing or broken
 * config never silences it, because a diary that stops without saying so is worse than none.
 */
export function enabled(): boolean {
  try {
    if (!existsSync(CONFIG_FILE)) return true;
    const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    return config.enabled !== false;
  } catch {
    return true;
  }
}

/** The skill id a call names, whatever key the engine used. */
export function skillName(input: unknown): string {
  if (input === null || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of ["name", "id", "skill", "skillId"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

export function ensureState(): void {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
}

/** A load enters the hub's load log (skill-gateway's LOAD_LOG), whatever tool made it. */
function record(load: Load, session: string): void {
  if (load.skill && enabled()) logSkillLoad({ ...load, session });
}

export interface Load { skill: string; client: string; via: string }

export interface Clock {
  lastActivity: number;
  lastSkillUse: number;
  lastReminder: number;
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
  state: Clock,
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

export const clocks = new Map<string, Clock>();

/** Notes one tool call of a session: a search or a load resets its clock, and `loaded` enters the diary. */
export function noteToolUse(session: string, call: { usesSkills: boolean; loaded?: Load }, now = Date.now()): Clock {
  let clock = clocks.get(session);
  if (!clock) clocks.set(session, (clock = { lastActivity: now, lastSkillUse: now, lastReminder: 0 }));
  clock.lastActivity = now;
  if (call.usesSkills) clock.lastSkillUse = now;
  if (call.loaded) record(call.loaded, session);
  return clock;
}

/**
 * Claude Code's side: the body of a PostToolUse hook in, the hook's answer out — the reminder when it is
 * due, else nothing. The session is active by definition, since it has just used a tool. A subagent's
 * skill enters the diary, but the reminder is for the session's own agent.
 */
export function onClaudeHook(input: any, now = Date.now()): object {
  const session = String(input?.session_id ?? "");
  if (!session || input.hook_event_name !== "PostToolUse" || !enabled()) return {};
  const tool = String(input.tool_name ?? "").split("__").pop()?.toLowerCase() ?? "";
  const loads = tool === "skill" || tool === "skills_load";
  const loaded = loads ? { skill: skillName(input.tool_input), client: "claude", via: tool === "skill" ? "Skill" : "skills_load" } : undefined;
  if (input.agent_id) {
    if (loaded) record(loaded, session);
    return {};
  }
  const clock = noteToolUse(session, { usesSkills: loads || tool === "skills_search", loaded }, now);
  if (!timedReminderOn() || !shouldRemind(clock, now, REMINDER_OPTIONS)) return {};
  clock.lastReminder = now;
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: REMINDER_TEXT } };
}
