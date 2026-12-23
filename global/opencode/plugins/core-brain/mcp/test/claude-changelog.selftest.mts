// The changelog for Claude Code, end to end on disposable folders: the OpenCode plugin behind
// claude-changelog.mts and the hook inputs Claude Code sends.
//   node mcp/test/claude-changelog.selftest.mts
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "core-brain-claude-changelog-"));
const feeds = join(root, "feeds");
mkdirSync(feeds);
const today = new Date().toISOString().slice(0, 10);
writeFileSync(join(feeds, "jarvis.changelog-feed.json"), JSON.stringify({
  source: "jarvis",
  title: "Jarvis",
  version: `${today}.1`,
  entries: [{
    version: `${today}.1`, date: today, title: "Transfer tools renamed",
    changes: ["voice_temporary_remove is now voice_transfer_remove."],
    renamed: { voice_temporary_remove: "voice_transfer_remove" },
  }],
}));
Object.assign(process.env, { CHANGELOG_DIR: feeds, CHANGELOG_STATE_DIR: join(root, "state") });
const changelog = await import("../claude-changelog.mts");
test.after(() => rmSync(root, { recursive: true, force: true }));

const prompt = (session: string) => changelog.onClaudeChangelogHook({ hook_event_name: "UserPromptSubmit", session_id: session, prompt: "hi" });
const context = (answer: any) => answer?.hookSpecificOutput?.additionalContext ?? "";

test("a new session is told the recent entries once, on its first prompt", async () => {
  const first = await prompt("claude-1");
  assert.equal((first as any).hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(context(first), /\[changelog\][\s\S]*Transfer tools renamed/);
  assert.equal(context(await prompt("claude-1")), "");
  assert.match(context(await prompt("claude-2")), /Transfer tools renamed/);
});

test("a call that uses an old name is told the new one, once", async () => {
  const used = { hook_event_name: "PostToolUse", session_id: "claude-3", tool_name: "mcp__jarvis__voice_temporary_remove", tool_input: {} };
  assert.match(context(await changelog.onClaudeChangelogHook(used)), /`voice_temporary_remove` was renamed to `voice_transfer_remove`/);
  assert.equal(context(await changelog.onClaudeChangelogHook(used)), "");
  const other = { ...used, session_id: "claude-3", tool_name: "mcp__jarvis__voice_transfer_remove" };
  assert.equal(context(await changelog.onClaudeChangelogHook(other)), "");
});

test("the tools answer through the service", async () => {
  assert.deepEqual((await changelog.changelogTools()).map((tool) => tool.name), ["changelog", "changelog_help"]);
  assert.match(await changelog.callChangelogTool("changelog", { source: "jarvis" }) ?? "", /jarvis — now at/);
  assert.match(await changelog.callChangelogTool("changelog_help", {}) ?? "", /what changed in the tools/);
  assert.equal(await changelog.callChangelogTool("skills_search", {}), null);
});

test("anything unexpected fails open", async () => {
  assert.deepEqual(await changelog.onClaudeChangelogHook({ hook_event_name: "UserPromptSubmit" }), {});
  assert.deepEqual(await changelog.onClaudeChangelogHook({ hook_event_name: "Stop", session_id: "x" }), {});
});
