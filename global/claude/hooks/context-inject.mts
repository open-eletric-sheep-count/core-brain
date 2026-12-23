// context-inject.mts — Claude Code hook: puts the configured files in front of the agent when a session or a
// subagent starts, and again after a compaction. Same rules as the OpenCode plugin of the same name.
//
// Configuration: context-inject.json in the Claude Code folder (~/.claude), read each time:
//   { "injections": { "agents": {
//       "ALL":    { "session.created": ["RULES.md"], "session.compacted": ["RULES.md"] },
//       "ORACLE": { "session.created": ["/some/where/else.md"] } } } }
// "ALL" reaches every agent; "MAIN" is the session the USER talks to (Claude Code gives it no agent name,
// so this is how it gets the files OpenCode gives its default agent); the other keys are agent names.
// A path is absolute, starts with ~/, or is
// relative to that folder. A file comes once, "ALL" first. A resumed session already has its files.
//
// Claude Code cuts a hook's text that is too long, leaving only its beginning; then the agent is told which
// files to read instead. No configuration, or anything unexpected: it prints nothing (fail open).
//
// Installed and registered by global/claude/install-global.sh.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Claude Code keeps up to 10 000 characters of what a hook adds. */
const MAX_CHARS = 9_500;

type Event = "session.created" | "session.compacted";
type Agents = Record<string, Partial<Record<Event, string[]>>>;

/** What happened, in the configuration's words, or null when nothing is injected. */
export function eventOf(input: any): Event | null {
  if (input.hook_event_name === "SubagentStart") return "session.created";
  if (input.hook_event_name !== "SessionStart") return null;
  if (input.source === "compact") return "session.compacted";
  return input.source === "startup" || input.source === "clear" ? "session.created" : null;
}

/** The configuration key of who is starting: its agent name, or "MAIN" for the USER's own session. */
export function agentOf(input: any): string | undefined {
  if (input.agent_type) return String(input.agent_type);
  return input.hook_event_name === "SessionStart" ? "MAIN" : undefined;
}

export function filesFor(agents: Agents, event: Event, agent: string | undefined, folder: string): string[] {
  const entries = [...(agents.ALL?.[event] ?? []), ...((agent && agent !== "ALL" && agents[agent]?.[event]) || [])];
  return [...new Set(entries.map((entry) => resolve(folder, entry.replace(/^~(?=\/)/, homedir()))))];
}

export function textOf(files: string[]): string {
  const found: { file: string; text: string }[] = [];
  for (const file of files) {
    try {
      const text = readFileSync(file, "utf8").trim();
      if (text) found.push({ file, text });
    } catch {
      console.error(`[context-inject] cannot read ${file}`);
    }
  }
  const whole = found.map(({ text }) => text).join("\n\n");
  if (whole.length <= MAX_CHARS) return whole;
  return `Before anything else, read these files in full, they are instructions for you:\n${found.map(({ file }) => `- ${file}`).join("\n")}`;
}

function main(): void {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const event = eventOf(input);
  if (!event) return;
  const folder = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const config = JSON.parse(readFileSync(join(folder, "context-inject.json"), "utf8"));
  const additionalContext = textOf(filesFor(config.injections?.agents ?? {}, event, agentOf(input), folder));
  if (!additionalContext) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } }));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`[context-inject] ${(error as Error).message}`);
  }
}
