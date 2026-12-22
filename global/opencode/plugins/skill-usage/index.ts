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

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  clocks, enabled, ensureState, noteToolUse, REMINDER_OPTIONS, REMINDER_TEXT, shouldRemind, skillName, STATE_DIR,
} from "./rules.mts";

const FIRST_SEEN_FILE = join(STATE_DIR, "skill-first-seen.json");
const SKILLS_DIR = join(homedir(), ".config", "opencode", "skills");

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

export default {
  id: "opencode-skill-usage",

  async setup(ctx: PluginContext): Promise<() => void> {
    if (!enabled()) return () => {};

    // First-seen is taken when the plugin loads, before any call: a skill that is never used still
    // gets its date, which is what makes «never used» answerable later.
    rememberFirstSeen();

    if (ctx.tool?.hook !== undefined) {
      await ctx.tool.hook("execute.before", async (event) => {
        try {
          const session = event.sessionID ?? "";
          if (session.length === 0) return;
          const tool = event.tool ?? "";
          const loaded = tool === "skill" ? skillName(event.input) : "";
          noteToolUse(session, { usesSkills: ["skill", "skills_search", "skills_load"].includes(tool), loaded });
        } catch {
          // Never throw into the tool call: a diary that breaks the work is worse than no diary.
        }
      });
    }

    // One timer for the whole machine, not one per session: it only reads the clocks.
    const timer = setInterval(() => {
      const synthetic = ctx.session?.synthetic;
      if (typeof synthetic !== "function") return;
      const now = Date.now();
      for (const [session, clock] of clocks) {
        if (!shouldRemind(clock, now, REMINDER_OPTIONS)) continue;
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
