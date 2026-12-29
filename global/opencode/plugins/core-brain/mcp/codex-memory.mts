// codex-memory.mts — the core-brain memory for Codex, served by the always-on service.
//
// Codex keeps no copy of the engine: a one-line command hook (global/codex/hooks/core-brain-hook.mjs)
// posts its input to /hook/codex/memory, and `core_memory` is a tool of /mcp/codex. Behind both runs the
// same OpenCode plugin Claude Code uses (claude-memory.mts), so the three CLIs share one store.
//
// Identity is fixed: every Codex session speaks as the agent CODEX_AGENT.
//
// Hooks (each fails open — no answer means Codex goes on):
//   SessionStart        → the memory block; after a compaction, the discarded window is learned first
//   UserPromptSubmit    → learns from the prompt, then the memory block

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { agents, plugin, readTranscript } from "./claude-memory.mts";

export const CODEX_AGENT = "codex";

type Hook = (event: Record<string, any>) => Promise<void>;
interface Host { hooks: Map<string, Hook>; options?: { home?: string } }
type Part = { type: string; text: string };

/** Answers one Codex hook. Never throws: an error is logged and the answer is empty. */
export async function onCodexMemoryHook(input: Record<string, any>): Promise<object> {
  try {
    if (typeof input.session_id !== "string" || !input.session_id) return {};
    agents.set(input.session_id, CODEX_AGENT);
    const { hooks } = await plugin();
    return await runNativeHook(input, { hooks });
  } catch (error) {
    console.error(`[core-brain mcp] codex memory hook: ${(error as Error)?.message ?? error}`);
    return {};
  }
}

/** Runs `core_memory` as the Codex agent. */
export async function callCodexMemoryTool(args: Record<string, unknown>): Promise<string> {
  const { tool } = await plugin();
  if (!tool) return "ERROR: core_memory is not available in the core-brain service.";
  agents.set(CODEX_AGENT, CODEX_AGENT);
  return (await tool.execute(args, { sessionID: CODEX_AGENT })).content;
}

export async function runNativeHook(input: Record<string, any>, host: Host): Promise<object> {
  const sessionID = input.session_id;
  if (typeof sessionID !== "string" || !sessionID) return {};
  const eventName = input.hook_event_name;
  if (eventName !== "SessionStart" && eventName !== "UserPromptSubmit") return {};
  if (eventName === "SessionStart" && input.transcript_path) {
    const delivery = pendingCompactions(input, host);
    let output = {};
    for (const checkpoint of delivery.pending) {
      const event = compactedEvent(input, delivery.rows, checkpoint.index);
      const retainedSystemLength = event.system.length;
      await host.hooks.get("compaction")!(event);
      // Only newly injected parts go back: the retained developer context is already in Codex's history.
      output = contextOutput(eventName, event.system.slice(retainedSystemLength));
      delivery.complete(checkpoint.key);
    }
    if (delivery.pending.length || input.source === "compact") return output;
  }
  if (eventName === "UserPromptSubmit") {
    await host.hooks.get("prompt")!({ sessionID, prompt: { text: input.prompt } });
  }
  const event = { sessionID, system: compactContinuationSystem(input) };
  const retainedSystemLength = event.system.length;
  await host.hooks.get("context")!(event);
  return contextOutput(eventName, event.system.slice(retainedSystemLength));
}

// Codex keeps its pending SessionStart queue in memory only. Which checkpoints were delivered is kept on
// disk, so a resume finishes a pending one without replaying the others. A thread's first ordinary start
// sets a baseline: nothing before it is harvested.
function pendingCompactions(input: Record<string, any>, host: Host) {
  const rows = transcriptRows(input);
  const checkpoints = rows.flatMap((row, index) => row.type === "compacted" ? [{
    index, key: createHash("sha256").update(JSON.stringify(row.payload)).digest("hex"),
  }] : []);
  if (input.source === "compact" && !checkpoints.length) {
    throw new Error("Compact SessionStart has no persisted checkpoint");
  }
  const home = host.options?.home || process.env.CORE_BRAIN_HOME || resolve(homedir(), ".config/core-brain");
  const directory = resolve(home, "codex-native-compaction");
  const path = resolve(directory, encodeURIComponent(input.session_id) + ".json");
  const complete = (key: string | null) => {
    mkdirSync(directory, { recursive: true });
    const temporary = path + "." + process.pid + ".tmp";
    writeFileSync(temporary, JSON.stringify({ lastCheckpoint: key }) + "\n");
    renameSync(temporary, path);
  };
  if (!existsSync(path)) {
    if (input.source !== "compact") {
      complete(checkpoints.at(-1)?.key ?? null);
      return { rows, pending: [], complete };
    }
    return { rows, pending: checkpoints.slice(-1), complete };
  }
  const state = JSON.parse(readFileSync(path, "utf8"));
  const previous = state.lastCheckpoint === null ? -1 : checkpoints.findIndex((checkpoint) => checkpoint.key === state.lastCheckpoint);
  if (state.lastCheckpoint !== null && previous < 0) {
    throw new Error("Compaction checkpoint delivery lineage changed; host reconstruction required");
  }
  return { rows, pending: checkpoints.slice(previous + 1), complete };
}

function contextOutput(eventName: string, system: Part[]): object {
  const additionalContext = system.map((part) => part.text).join("\n");
  return additionalContext ? { hookSpecificOutput: { hookEventName: eventName, additionalContext } } : {};
}

// Codex writes the installed replacement_history before it queues SessionStart(source=compact). Only the
// named session is replayed, up to that checkpoint; older discarded windows are not harvested again.
function transcriptRows(input: Record<string, any>): any[] {
  if (typeof input.transcript_path !== "string" || !input.transcript_path) {
    throw new Error("Compact SessionStart requires transcript_path");
  }
  const lines = readTranscript(input.transcript_path).split("\n");
  const rows: any[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    try { rows.push(JSON.parse(lines[index])); }
    catch (error) {
      // Codex may be appending the last line; a broken complete line is an error.
      if (index === lines.length - 1) break;
      throw error;
    }
  }
  const meta = rows.find((row) => row.type === "session_meta")?.payload;
  if (meta?.id !== input.session_id) throw new Error("Compaction transcript session mismatch");
  return rows;
}

function systemParts(items: any[]): Part[] {
  return items.filter((item) => item.type === "message" && ["developer", "system"].includes(item.role))
    .flatMap((item) => {
      if (typeof item.content === "string") return [{ type: "text", text: item.content }];
      return (item.content ?? []).filter((part: any) => typeof part?.text === "string")
        .map((part: any) => ({ type: "text", text: part.text }));
    });
}

// SessionStart(compact) and UserPromptSubmit can run in the same turn: the developer parts Codex already
// inserted in this turn go to the plugin, so its own marker check sees them.
function compactContinuationSystem(input: Record<string, any>): Part[] {
  if (!input.turn_id || !input.transcript_path) return [];
  const rows = transcriptRows(input);
  const checkpointIndex = rows.findLastIndex((row) => row.type === "compacted");
  if (checkpointIndex < 0) return [];
  return systemParts(rows.slice(checkpointIndex + 1)
    .filter((row) => row.type === "response_item"
      && row.payload.internal_chat_message_metadata_passthrough?.turn_id === input.turn_id)
    .map((row) => row.payload));
}

function compactedEvent(input: Record<string, any>, rows: any[], checkpointIndex: number) {
  if (checkpointIndex < 0) throw new Error("Compact SessionStart has no persisted checkpoint");
  const replacement = rows[checkpointIndex].payload?.replacement_history;
  if (!Array.isArray(replacement)) throw new Error("Compaction checkpoint requires replacement_history");
  let history: any[] = [];
  for (const row of rows.slice(0, checkpointIndex)) {
    if (row.type === "response_item") history.push(row.payload);
    else if (row.type === "compacted") {
      if (!Array.isArray(row.payload?.replacement_history)) {
        throw new Error("Previous compaction checkpoint requires replacement_history");
      }
      history = row.payload.replacement_history;
    } else if (row.type === "event_msg" && row.payload?.type === "thread_rolled_back") {
      // A rollback can invalidate an earlier checkpoint: a forward replay would not be the real context.
      throw new Error("Compaction transcript rollback requires host reconstruction");
    }
  }
  const message = (item: any) => {
    if (item?.type !== "message") return null;
    if (typeof item.content === "string") return { role: item.role, content: item.content };
    if (!Array.isArray(item.content)) return null;
    return { role: item.role, parts: item.content.filter((part: any) => typeof part?.text === "string")
      .map((part: any) => ({ text: part.text })) };
  };
  const retained = new Map<string, number>();
  for (const item of replacement) {
    const translated = message(item);
    if (!translated) continue;
    const key = JSON.stringify(translated);
    retained.set(key, (retained.get(key) ?? 0) + 1);
  }
  const messages: any[] = [];
  for (const item of history) {
    const translated = message(item);
    if (!translated) continue;
    const key = JSON.stringify(translated);
    const count = retained.get(key) ?? 0;
    if (count) retained.set(key, count - 1);
    else messages.push(translated);
  }
  // Resume and compact starts can both be pending: developer context inserted after the checkpoint is live.
  const nextCheckpoint = rows.findIndex((row, index) => index > checkpointIndex && row.type === "compacted");
  const system = systemParts([...replacement,
    ...rows.slice(checkpointIndex + 1, nextCheckpoint < 0 ? rows.length : nextCheckpoint)
      .filter((row) => row.type === "response_item").map((row) => row.payload)]);
  return { sessionID: input.session_id, messages, system };
}
