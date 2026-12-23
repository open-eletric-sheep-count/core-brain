// node --test global/claude/hooks/context-inject.test.mts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentOf, eventOf, filesFor } from "./context-inject.mts";

const folder = mkdtempSync(join(tmpdir(), "context-inject-"));
writeFileSync(join(folder, "rules.md"), "RULES\n");
writeFileSync(join(folder, "oracle.md"), "FOR ORACLE\n");
writeFileSync(join(folder, "big.md"), "x".repeat(12_000));
const configure = (agents: object) => writeFileSync(join(folder, "context-inject.json"), JSON.stringify({ injections: { agents } }));

function run(input: object) {
  const { stdout, status } = spawnSync(process.execPath, [join(import.meta.dirname, "context-inject.mts")], {
    input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: folder },
  });
  assert.equal(status, 0);
  return stdout ? JSON.parse(stdout).hookSpecificOutput : null;
}

test("start, clear, compaction and subagents inject; a resumed session does not", () => {
  const start = (source: string) => eventOf({ hook_event_name: "SessionStart", source });
  assert.deepEqual(["startup", "clear", "compact", "resume"].map(start),
    ["session.created", "session.created", "session.compacted", null]);
  assert.equal(eventOf({ hook_event_name: "SubagentStart" }), "session.created");
  assert.equal(eventOf({ hook_event_name: "Stop" }), null);
});

test("ALL comes first, each file once, paths from the folder, the home or the root", () => {
  const agents = { ALL: { "session.created": ["a.md", "~/b.md"] }, ORACLE: { "session.created": ["/c.md", "a.md"] } };
  assert.deepEqual(filesFor(agents, "session.created", "ORACLE", "/f"), ["/f/a.md", join(homedir(), "b.md"), "/c.md"]);
  assert.deepEqual(filesFor(agents, "session.created", undefined, "/f"), ["/f/a.md", join(homedir(), "b.md")]);
  assert.deepEqual(filesFor(agents, "session.compacted", "ORACLE", "/f"), []);
});

test("the hook answers with the files of the agent, a missing one left out", () => {
  configure({ ALL: { "session.created": ["rules.md", "missing.md"] }, ORACLE: { "session.created": ["oracle.md"] } });
  assert.deepEqual(run({ hook_event_name: "SessionStart", source: "startup", agent_type: "ORACLE" }),
    { hookEventName: "SessionStart", additionalContext: "RULES\n\nFOR ORACLE" });
  assert.deepEqual(run({ hook_event_name: "SubagentStart", agent_type: "TESTER" }),
    { hookEventName: "SubagentStart", additionalContext: "RULES" });
  assert.equal(run({ hook_event_name: "SessionStart", source: "compact" }), null);
});

test("the USER's own session is MAIN; a subagent without a name gets only ALL", () => {
  assert.equal(agentOf({ hook_event_name: "SessionStart", source: "startup" }), "MAIN");
  assert.equal(agentOf({ hook_event_name: "SessionStart", agent_type: "ORACLE" }), "ORACLE");
  assert.equal(agentOf({ hook_event_name: "SubagentStart" }), undefined);
  configure({ ALL: { "session.created": ["rules.md"] }, MAIN: { "session.created": ["oracle.md"] } });
  assert.deepEqual(run({ hook_event_name: "SessionStart", source: "startup" }),
    { hookEventName: "SessionStart", additionalContext: "RULES\n\nFOR ORACLE" });
  assert.deepEqual(run({ hook_event_name: "SubagentStart", agent_type: "general-purpose" }),
    { hookEventName: "SubagentStart", additionalContext: "RULES" });
});

test("too long for a hook: the agent is told what to read", () => {
  configure({ ALL: { "session.created": ["rules.md", "big.md"] } });
  const { additionalContext } = run({ hook_event_name: "SessionStart", source: "startup" });
  assert.ok(additionalContext.length < 1_000);
  assert.ok(additionalContext.includes(join(folder, "rules.md")) && additionalContext.includes(join(folder, "big.md")));
});

test("no configuration, or a broken one: nothing", () => {
  writeFileSync(join(folder, "context-inject.json"), "{");
  assert.equal(run({ hook_event_name: "SessionStart", source: "startup" }), null);
});
