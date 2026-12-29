// The memory for Claude Code, end to end on a disposable store: the service's /memory/* routes, the OpenCode
// plugin behind claude-memory.mts, and the hook inputs Claude Code sends. Offline (fixture embedder).
//   node mcp/test/claude-memory.selftest.mts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "core-brain-claude-memory-"));
const home = join(root, "store");
const claude = join(root, "claude");
mkdirSync(home);
mkdirSync(join(claude, "agents"), { recursive: true });
writeFileSync(join(claude, "agents", "DEVELOPER.md"), "---\nname: DEVELOPER\n---\n");
writeFileSync(join(home, "config.json"), JSON.stringify({
  agents: [
    { name: "ORACLE", hasGlobalAccess: true, private: false, inject: true },
    { name: "DEVELOPER", hasGlobalAccess: true, private: true, inject: true },
  ],
  memoriesPerContext: 5,
  compactionLearnings: true,
  promptLearnings: true,
}));
Object.assign(process.env, {
  CORE_BRAIN_HOME: home, CORE_BRAIN_STORE: "json", CORE_BRAIN_EMBEDDER: "fixture", CLAUDE_CONFIG_DIR: claude,
});

const { memoryRoute } = await import("../memory-routes.mts");
const server = createServer((request, response) => void memoryRoute(request, response));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
process.env.CORE_BRAIN_SERVICE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const memory = await import("../claude-memory.mts");
test.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });

const main = { session_id: "s1" };
const developer = { session_id: "s1", agent_id: "a1", agent_type: "DEVELOPER" };
const nameless = { session_id: "s1", agent_id: "a2", agent_type: "general-purpose" };

/** What Claude Code would run: PreToolUse, then the tool with the input the hook gave back. */
async function call(who: object, input: object): Promise<string> {
  const pre: any = await memory.onClaudeMemoryHook({ ...who, hook_event_name: "PreToolUse", tool_name: "mcp__core-brain__core_memory", tool_input: input });
  return memory.callMemoryTool(pre.hookSpecificOutput.updatedInput);
}

test("who is calling: the USER's session is ORACLE, an agent file names a subagent, the rest is nameless", () => {
  assert.equal(memory.agentOf(main), "ORACLE");
  assert.equal(memory.agentOf(developer), "DEVELOPER");
  assert.equal(memory.agentOf(nameless), memory.NAMELESS);
  assert.equal(memory.callerOf(developer), "s1/a1");
});

test("the tool stores for the caller the hook wrote; without it, nothing happens", async () => {
  assert.match(await call(main, { op: "who" }), /ORACLE/);
  assert.match(await call(developer, { op: "who" }), /DEVELOPER/);
  assert.match(await memory.callMemoryTool({ op: "who" }), /^ERROR: core_memory does not know who is calling/);
  assert.match(await memory.callMemoryTool({ op: "who", claudeCaller: "forged" }), /^ERROR/);
  assert.match(await call(main, { op: "store", text: "Gand keeps the release notes in Portuguese" }), /"id"/);
});

test("a nameless subagent's memory goes to global, where ORACLE finds it", async () => {
  const stored = await call(nameless, { op: "store", text: "The staging database is rebuilt every Monday" });
  assert.match(stored, /global/, stored);
  assert.match(await call(main, { op: "recall", query: "staging database Monday" }), /rebuilt every Monday/);
});

test("the session start carries the memory block once; a compaction brings it back", async () => {
  const first: any = await memory.onClaudeMemoryHook({ ...main, hook_event_name: "SessionStart", source: "startup" });
  assert.match(first.hookSpecificOutput.additionalContext, /release notes in Portuguese/);
  assert.deepEqual(await memory.onClaudeMemoryHook({ ...main, hook_event_name: "SessionStart", source: "startup" }), {});
  const again: any = await memory.onClaudeMemoryHook({ ...main, hook_event_name: "SessionStart", source: "compact" });
  assert.match(again.hookSpecificOutput.additionalContext, /release notes in Portuguese/);
});

test("a durable sentence in a prompt is learned; the transcript before a compaction too", async () => {
  await memory.onClaudeMemoryHook({ ...main, hook_event_name: "UserPromptSubmit", prompt: "From now on, always run the linter before every commit." });
  assert.match(await call(main, { op: "recall", query: "linter commit" }), /always run the linter/);
  mkdirSync(join(claude, "projects", "p"), { recursive: true });
  const transcript = join(claude, "projects", "p", "transcript.jsonl");
  writeFileSync(transcript, [
    { type: "user", message: { role: "user", content: "Remember that the invoices folder is never synced to the cloud." } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Understood." }] } },
  ].map((line) => JSON.stringify(line)).join("\n"));
  assert.deepEqual(await memory.onClaudeMemoryHook({ ...main, hook_event_name: "PreCompact", trigger: "auto", transcript_path: transcript }), {});
  assert.match(await call(main, { op: "recall", query: "invoices folder synced" }), /never synced to the cloud/);
});

test("the tool is listed with the plugin's own schema, and help needs no caller", async () => {
  const tool: any = await memory.memoryTool();
  assert.equal(tool.name, "core_memory");
  assert.ok(!JSON.stringify(tool.inputSchema).includes("claudeCaller"));
  assert.match(await memory.callMemoryTool({ op: "help" }), /core_memory/);
});

// Audit 2026-12-27 (hardening): PreCompact read any path it was given, a FIFO included (the read blocks).
test("a transcript is read only as a file under the Claude projects folder", async () => {
  const outside = join(root, "elsewhere.jsonl");
  writeFileSync(outside, JSON.stringify({ type: "user", message: { role: "user", content: "Remember that the garage code is never written down." } }));
  assert.deepEqual(await memory.onClaudeMemoryHook({ ...main, hook_event_name: "PreCompact", trigger: "auto", transcript_path: outside }), {});
  assert.doesNotMatch(await call(main, { op: "recall", query: "garage code written" }), /garage code/);
  const fifo = join(claude, "projects", "p", "fifo.jsonl");
  execFileSync("mkfifo", [fifo]);
  const answer = memory.onClaudeMemoryHook({ ...main, hook_event_name: "PreCompact", trigger: "auto", transcript_path: fifo });
  const late = new Promise((done) => setTimeout(() => done("blocked"), 3000).unref());
  assert.deepEqual(await Promise.race([answer, late]), {});
});
