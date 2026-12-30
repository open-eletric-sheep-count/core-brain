// The clients' own files are joined, never replaced: the installer reads what is on disk, adds only what
// is missing, keeps everything else where it was, and always corrects three things in core-brain's own
// entries — the program's path, the port and the key (USER, 2026-12-30).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "installer", "bin.mjs");

function run(home, ...args) {
  return execFileSync(process.execPath, [BIN, "install", "--yes", ...args, "--home", home, "--no-service", "--no-runtime"], { encoding: "utf8" });
}

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const opencodeFile = (home) => path.join(home, ".config", "opencode", "opencode.json");
const settingsFile = (home) => path.join(home, ".claude", "settings.json");
const codexFile = (home) => path.join(home, ".codex", "config.toml");

function homeWith(files) {
  const home = mkdtempSync(path.join(os.tmpdir(), "core-brain-client-config-"));
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(home, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return home;
}

function withHome(files, body) {
  const home = homeWith(files);
  try {
    body(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("opencode.json that does not exist is made with core-brain's server only", () => withHome({}, (home) => {
  run(home, "--clients", "opencode");
  const config = json(opencodeFile(home));
  assert.deepEqual(Object.keys(config), ["mcp"]);
  assert.deepEqual(Object.keys(config.mcp.servers), ["core-brain"]);
}));

test("opencode.json without mcp keeps its agents, models and permissions, and gains the server", () => {
  const mine = { model: "mine", agent: { ORACLE: { model: "mine/oracle", steps: 24 } }, permission: { bash: "ask" } };
  withHome({ ".config/opencode/opencode.json": mine }, (home) => {
    run(home, "--clients", "opencode");
    const config = json(opencodeFile(home));
    assert.deepEqual(config.agent, mine.agent);
    assert.deepEqual(config.permission, mine.permission);
    assert.equal(config.model, "mine");
    assert.ok(config.mcp.servers["core-brain"]);
  });
});

test("opencode.json without an agent section is not given one", () => withHome({ ".config/opencode/opencode.json": { model: "mine" } }, (home) => {
  run(home, "--clients", "opencode");
  assert.equal("agent" in json(opencodeFile(home)), false);
}));

test("an old core-brain server entry is corrected in its place, and the user's own keys in it stay", () => {
  const mine = { mcp: { servers: {
    first: { type: "remote", url: "http://first" },
    "core-brain": { type: "local", command: ["/old/node", "/old/server.js"], environment: { CORE_BRAIN_HOME: "/old", MINE: "1" }, timeout: 99 },
    last: { type: "remote", url: "http://last" },
  } } };
  withHome({ ".config/opencode/opencode.json": mine }, (home) => {
    run(home, "--clients", "opencode");
    const servers = json(opencodeFile(home)).mcp.servers;
    assert.deepEqual(Object.keys(servers), ["first", "core-brain", "last"], "the order stays");
    const entry = servers["core-brain"];
    assert.equal(entry.command[0], process.execPath, "the program's path is corrected");
    assert.equal(entry.environment.CORE_BRAIN_HOME, path.join(home, ".config", "core-brain"));
    assert.equal(entry.environment.MINE, "1", "a key only the user has stays");
    assert.equal(entry.timeout, 99);
  });
});

test("a second install with nothing new writes nothing, even when the user's formatting differs", () => withHome({}, (home) => {
  run(home, "--clients", "opencode,claude");
  for (const file of [opencodeFile(home), settingsFile(home)]) writeFileSync(file, JSON.stringify(json(file)));
  const before = [opencodeFile(home), settingsFile(home)].map((file) => statSync(file).mtimeMs);
  assert.match(run(home, "--clients", "opencode,claude"), /files to write: 0/);
  assert.deepEqual([opencodeFile(home), settingsFile(home)].map((file) => statSync(file).mtimeMs), before);
}));

test("opencode.json with comments is never rewritten: the installer says what to add by hand", () => {
  const text = '{\n  // my model\n  "model": "mine"\n}\n';
  withHome({ ".config/opencode/opencode.json": text }, (home) => {
    const output = run(home, "--clients", "opencode");
    assert.equal(readFileSync(opencodeFile(home), "utf8"), text);
    assert.match(output, /opencode\.json.*comments.*core-brain/s);
  });
});

test("an opencode.json that is not valid JSON is left alone and named", () => {
  const text = '{ "model": "mine", ';
  withHome({ ".config/opencode/opencode.json": text }, (home) => {
    const output = run(home, "--clients", "opencode");
    assert.equal(readFileSync(opencodeFile(home), "utf8"), text);
    assert.match(output, /opencode\.json/);
  });
});

test("Claude hooks: core-brain's are updated in their place, the user's and Jarvis's keep their order", () => {
  const settings = { theme: "dark", hooks: { UserPromptSubmit: [
    { hooks: [{ type: "command", command: "mine.sh" }] },
    { hooks: [{ type: "http", url: "http://127.0.0.1:7000/hook/claude/memory", headers: { Authorization: "Bearer old" }, timeout: 10 }] },
    { hooks: [{ type: "command", command: 'node "$HOME/.claude/hooks/jarvis/todo-reminder.mts"', timeout: 5 }] },
  ] } };
  withHome({ ".claude/settings.json": settings }, (home) => {
    run(home, "--clients", "claude");
    const groups = json(settingsFile(home)).hooks.UserPromptSubmit;
    const commands = groups.map((group) => group.hooks[0].command ?? group.hooks[0].url);
    assert.equal(commands[0], "mine.sh");
    assert.match(commands[1], /127\.0\.0\.1:7130\/hook\/claude\/memory$/, "the port is corrected in its place");
    assert.match(commands[2], /jarvis\/todo-reminder\.mts/);
    const key = readFileSync(path.join(home, ".config", "core-brain", "service-token"), "utf8").trim();
    assert.equal(groups[1].hooks[0].headers.Authorization, `Bearer ${key}`, "the key is corrected");
    assert.equal(json(settingsFile(home)).theme, "dark");
  });
});

test("Claude hooks: a core-brain hook that was removed by hand comes back at the end of its event", () => {
  withHome({ ".claude/settings.json": { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "mine.sh" }] }] } } }, (home) => {
    run(home, "--clients", "claude");
    const groups = json(settingsFile(home)).hooks.UserPromptSubmit;
    assert.equal(groups[0].hooks[0].command, "mine.sh");
    assert.ok(groups.slice(1).some((group) => /\/hook\/claude\/memory$/.test(group.hooks[0].url ?? "")));
  });
});

test("Codex: core-brain's table is corrected in its place; the user's tables and own keys stay", () => {
  const toml = '[model]\nname = "mine"\n\n[mcp_servers.core-brain]\nurl = "http://127.0.0.1:7000/mcp/codex"\nstartup_timeout_sec = 30\n\n[mcp_servers.other]\ncommand = "other"\n';
  withHome({ ".codex/config.toml": toml }, (home) => {
    run(home, "--clients", "codex");
    const after = readFileSync(codexFile(home), "utf8");
    assert.ok(after.indexOf("[mcp_servers.core-brain]") < after.indexOf("[mcp_servers.other]"), "the order stays");
    assert.match(after, /url = "http:\/\/127\.0\.0\.1:7130\/mcp\/codex"/, "the port is corrected");
    assert.match(after, /startup_timeout_sec = 30/, "a key only the user has stays");
    assert.match(after, /\[model\]\nname = "mine"/);
  });
});

test("Memory policy: every key it lacks comes from the template; the user's values and agents stay", () => {
  const mine = { memoryMaxChars: 1234, labs: true, crontab: { configFile: "/mine/crontab.json" }, agents: [{ name: "MINE", private: true, hasGlobalAccess: false, inject: false }] };
  withHome({ ".config/core-brain/config.json": mine }, (home) => {
    run(home, "--clients", "opencode");
    const policyFile = path.join(home, ".config", "core-brain", "config.json");
    const policy = json(policyFile);
    assert.equal(policy.memoryMaxChars, 1234);
    assert.equal(policy.labs, true);
    assert.deepEqual(policy.crontab, mine.crontab);
    assert.deepEqual(policy.agents.find((row) => row.name === "MINE"), mine.agents[0]);
    for (const key of ["memoryHalfLifeDays", "memoryMaxIdleDays", "compactionLearnings", "promptLearnings", "scoreDecay"]) {
      assert.ok(key in policy, `${key} is added`);
    }
    const before = statSync(policyFile).mtimeMs;
    run(home, "--clients", "opencode");
    assert.equal(statSync(policyFile).mtimeMs, before, "a second install writes nothing");
  });
});

test("A skill or plugin file no longer shipped is removed; the user's files and config.json stay", () => withHome({}, (home) => {
  run(home, "--clients", "opencode");
  const memoryHome = path.join(home, ".config", "core-brain");
  const manifestFile = path.join(memoryHome, "install.json");
  const oldSkill = path.join(memoryHome, "skills", "old-skill", "SKILL.md");
  const oldPluginFile = path.join(home, ".config", "opencode", "plugins", "core-brain", "old-module.ts");
  const oldPluginConfig = path.join(home, ".config", "opencode", "plugins", "old-plugin", "config.json");
  const mine = path.join(memoryHome, "skills", "my-skill", "SKILL.md");
  for (const file of [oldSkill, oldPluginFile, oldPluginConfig, mine]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "x");
  }
  const manifest = json(manifestFile);
  manifest.created.push(oldSkill, oldPluginFile, oldPluginConfig);
  writeFileSync(manifestFile, JSON.stringify(manifest));

  const report = run(home, "--clients", "opencode");

  assert.match(report, /files no longer shipped, removed: 2/);
  assert.ok(!existsSync(oldSkill) && !existsSync(path.dirname(oldSkill)), "the old skill and its empty folder go");
  assert.ok(!existsSync(oldPluginFile), "the old plugin file goes");
  assert.ok(existsSync(path.join(home, ".config", "opencode", "plugins", "core-brain", "index.ts")), "shipped files stay");
  assert.ok(existsSync(oldPluginConfig), "a config.json stays: it holds the user's values");
  assert.ok(existsSync(mine), "a file the user made stays");
  assert.ok(!json(manifestFile).created.some((file) => file === oldSkill || file === oldPluginFile), "the record forgets them");
}));
