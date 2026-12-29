// claude-memory.mts — the core-brain memory for Claude Code, served by the always-on service.
//
// Claude Code keeps no plugin of ours: its hooks (type "http") post their input here, and the `core_memory`
// tool is one more tool of the service's MCP endpoint. Behind both runs the OpenCode plugin itself
// (`../index.ts`), unchanged, given a small context that speaks its language: the same rules decide what is
// injected, learned and stored, for both CLIs, and its engine is the service's (`remote-engine.ts`).
//
// Who is calling — the engine's identity, never a tool input:
//   - the session the USER talks to has no agent name in Claude Code: it is MAIN_AGENT (ORACLE);
//   - a subagent with its own agent file in ~/.claude/agents is that agent;
//   - a subagent without one (general-purpose, Explore, …) is NAMELESS and its memories go to `global`.
// The PreToolUse hook writes the caller into the tool's input (`updatedInput`), so the model cannot pick
// another agent's memory; a call that arrives without it is refused.
//
// Hooks (all optional, each fails open — no answer means Claude Code goes on):
//   SessionStart, SubagentStart → the memory block, as additionalContext
//   UserPromptSubmit            → learns from the prompt; a new block only when it changed
//   PreCompact                  → learns from the transcript about to be discarded (nothing is printed:
//                                 PreCompact's output would become compaction instructions)
//   SessionStart(compact)       → the block again, since the compaction dropped it
//   PreToolUse(core_memory)     → the caller written into the input

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

export const MAIN_AGENT = process.env.CORE_BRAIN_CLAUDE_MAIN_AGENT || "ORACLE";
export const NAMELESS = "SUBAGENT";
/** The tool's input field the PreToolUse hook fills; the model never sees it in the schema. */
export const CALLER_FIELD = "claudeCaller";

type Hook = (event: Record<string, unknown>) => Promise<void>;
interface Tool { name: string; description: string; input: Record<string, unknown>; execute(input: unknown, arg?: unknown): Promise<{ content: string }> }

export const agents = new Map<string, string>(); // caller key → agent name
const lastBlock = new Map<string, string>(); // caller key → the block last given to Claude Code
let loaded: Promise<{ hooks: Map<string, Hook>; tool: Tool | null }> | null = null;

function claudeFolder(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

/** The agent a hook input speaks for, by the rules at the top of this file. */
export function agentOf(input: Record<string, any>): string {
  const type = typeof input.agent_type === "string" ? input.agent_type : "";
  if (!type) return MAIN_AGENT;
  return existsSync(join(claudeFolder(), "agents", `${type}.md`)) ? type : NAMELESS;
}

/** One caller: the session, and inside it the subagent (subagents share their parent's session id). */
export function callerOf(input: Record<string, any>): string {
  return input.agent_id ? `${input.session_id}/${input.agent_id}` : String(input.session_id ?? "");
}

/** The OpenCode plugin, loaded once and shared with the Codex hooks (codex-memory.mts). */
export function plugin() {
  loaded ??= (async () => {
    const hooks = new Map<string, Hook>();
    let tool: Tool | null = null;
    const { default: corePlugin } = await import("../index.ts");
    await corePlugin.setup({
      tool: { transform: async (edit: (editor: { add(tool: Tool): void }) => void) => (edit({ add: (t) => { tool = t; } }), { dispose() {} }) },
      session: {
        hook: async (name: string, handler: Hook) => (hooks.set(name, handler), { dispose() {} }),
        get: async ({ sessionID }: { sessionID: string }) => ({ agent: agents.get(sessionID) ?? null }),
      },
    } as any);
    return { hooks, tool };
  })();
  return loaded;
}

/** The block the plugin's `context` hook builds for this caller, or "" when nothing is due. */
async function block(caller: string): Promise<string> {
  const { hooks } = await plugin();
  const system: Array<{ text?: string }> = [];
  await hooks.get("context")?.({ sessionID: caller, system });
  return system.map((part) => part.text ?? "").join("\n\n");
}

/** Only what Claude Code has not been given yet: a repeated block would pile up in its history. */
async function freshBlock(caller: string): Promise<string> {
  const text = await block(caller);
  if (!text || lastBlock.get(caller) === text) return "";
  lastBlock.set(caller, text);
  return text;
}

/**
 * The text of a transcript a hook named, read only when it is a regular file under `folder`.
 * Audit 2026-12-27 (hardening): any path was read, a FIFO included, and that read blocks the service.
 */
export function readTranscript(path: string, folder?: string): string {
  const real = realpathSync(path);
  if (folder !== undefined && !real.startsWith(realpathSync(folder) + sep)) {
    throw new Error(`transcript ${path} is outside ${folder}`);
  }
  if (!statSync(real).isFile()) throw new Error(`transcript ${path} is not a regular file`);
  return readFileSync(real, "utf8");
}

/** The text of the user and assistant messages of a Claude Code transcript (JSON lines). */
export function transcriptMessages(path: string): Array<{ role: string; content: string }> {
  const messages: Array<{ role: string; content: string }> = [];
  for (const line of readTranscript(path, join(claudeFolder(), "projects")).split("\n")) {
    let entry: any;
    try { entry = JSON.parse(line); } catch { continue; }
    const message = entry?.message;
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    const content = typeof message.content === "string" ? message.content
      : Array.isArray(message.content) ? message.content.filter((part: any) => part?.type === "text").map((part: any) => part.text).join("\n") : "";
    if (content.trim()) messages.push({ role: message.role, content });
  }
  return messages;
}

const context = (event: string, text: string) => text ? { hookSpecificOutput: { hookEventName: event, additionalContext: text } } : {};

/** Answers one Claude Code hook. Never throws: an error is logged and the answer is empty. */
export async function onClaudeMemoryHook(input: Record<string, any>): Promise<object> {
  try {
    const event = String(input.hook_event_name ?? "");
    const caller = callerOf(input);
    if (!caller) return {};
    agents.set(caller, agentOf(input));
    const { hooks } = await plugin();
    switch (event) {
      case "SessionStart":
        if (input.source === "resume") return {};
        if (input.source === "compact" || input.source === "clear") lastBlock.delete(caller);
        return context(event, await freshBlock(caller));
      case "SubagentStart":
        return context(event, await freshBlock(caller));
      case "UserPromptSubmit":
        await hooks.get("prompt")?.({ sessionID: caller, prompt: { text: String(input.prompt ?? "") } });
        return context(event, await freshBlock(caller));
      case "PreCompact":
        if (typeof input.transcript_path === "string" && existsSync(input.transcript_path)) {
          await hooks.get("compaction")?.({ sessionID: caller, messages: transcriptMessages(input.transcript_path), system: [] });
        }
        return {};
      case "PreToolUse":
        return {
          hookSpecificOutput: {
            hookEventName: event,
            updatedInput: { ...(input.tool_input ?? {}), [CALLER_FIELD]: caller },
          },
        };
      default:
        return {};
    }
  } catch (error) {
    console.error(`[core-brain mcp] claude memory hook: ${(error as Error)?.message ?? error}`);
    return {};
  }
}

/** `core_memory` as an MCP tool of the service, or null before the plugin is loaded. */
export async function memoryTool(): Promise<{ name: string; description: string; inputSchema: object } | null> {
  const { tool } = await plugin();
  if (!tool) return null;
  const schema = tool.input as Record<string, any>;
  // The caller field is accepted (the hook adds it) but not shown: the model has nothing to fill in.
  return { name: tool.name, description: tool.description, inputSchema: { ...schema, additionalProperties: true } };
}

/** Runs `core_memory` for the caller the PreToolUse hook wrote; refuses a call without one. */
export async function callMemoryTool(args: Record<string, unknown>): Promise<string> {
  const { tool } = await plugin();
  if (!tool) return "ERROR: core_memory is not available in the core-brain service.";
  const { [CALLER_FIELD]: caller, ...input } = args;
  if (input.op === "help") return (await tool.execute(input)).content;
  if (typeof caller !== "string" || !agents.has(caller)) {
    return "ERROR: core_memory does not know who is calling: the core-brain PreToolUse hook for this tool is " +
      "not installed (run core-brain's global/claude/install-global.sh). Nothing was read or written.";
  }
  // A subagent without its own agent file keeps nothing private: what it stores goes to global.
  if (agents.get(caller) === NAMELESS && input.op === "store") input.target = "global";
  return (await tool.execute(input, { sessionID: caller })).content;
}
