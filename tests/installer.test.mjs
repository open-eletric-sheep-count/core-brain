// The npm installer, run the way a user runs it, on a throwaway home folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { serviceFor } from "../installer/service.mjs";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "installer", "bin.mjs");

function run(home, ...args) {
  return execFileSync(process.execPath, [BIN, ...args, "--home", home, "--no-service", "--no-runtime"], { encoding: "utf8" });
}

function json(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function serviceToken(home) {
  return readFileSync(path.join(home, ".config", "core-brain", "service-token"), "utf8").trim();
}

/** Every key the clients were given: the Claude Code hooks, the Codex MCP entry, and the Claude Code MCP helper's answer. */
function keysGiven(home) {
  const settings = json(path.join(home, ".claude", "settings.json"));
  const hookKeys = Object.values(settings.hooks).flat().flatMap((group) => group.hooks)
    .filter((hook) => hook.type === "http").map((hook) => hook.headers?.Authorization);
  const toml = readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
  const helper = json(path.join(home, ".claude.json")).mcpServers["core-brain"].headersHelper;
  const helperAnswer = JSON.parse(execFileSync("sh", ["-c", helper], { encoding: "utf8" }));
  return [...new Set([...hookKeys, toml.match(/http_headers = \{ "Authorization" = "([^"]+)" \}/)?.[1], helperAnswer.Authorization])];
}

function homeWithUserSettings() {
  const home = mkdtempSync(path.join(os.tmpdir(), "core-brain-installer-"));
  mkdirSync(path.join(home, ".codex"));
  writeFileSync(path.join(home, ".codex", "config.toml"), '[model]\nname = "mine"\n\n[mcp_servers.other]\ncommand = "other"\n');
  mkdirSync(path.join(home, ".claude"));
  writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ theme: "dark", hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "mine.sh" }] }] } }));
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ model: "mine", mcp: { servers: { other: { type: "remote" } } } }));
  return home;
}

test("installing for the three clients keeps every setting of the user and records the main client", () => {
  const home = homeWithUserSettings();
  try {
    run(home, "install", "--yes", "--clients", "opencode,codex,claude", "--main", "claude");

    const opencode = json(path.join(home, ".config", "opencode", "opencode.json"));
    assert.equal(opencode.model, "mine");
    assert.deepEqual(Object.keys(opencode.mcp.servers), ["other", "core-brain"]);
    const toml = readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.match(toml, /\[mcp_servers\.other\]\ncommand = "other"/);
    assert.match(toml, /\[mcp_servers\.core-brain\]\nurl = "http:\/\/127\.0\.0\.1:7130\/mcp\/codex"/);
    assert.doesNotMatch(toml, /core-brain-skills/);
    assert.ok(!existsSync(path.join(home, ".codex", "adapters", "core-brain")));
    const codexHooks = json(path.join(home, ".codex", "hooks.json")).hooks;
    const tokenPath = path.join(home, ".config", "core-brain", "service-token");
    assert.match(codexHooks.UserPromptSubmit.at(-1).hooks[0].command, new RegExp(`core-brain-hook\\.mjs 7130 ${tokenPath}$`));
    assert.ok(existsSync(path.join(home, ".config", "core-brain", "skills", "telescope", "SKILL.md")));
    assert.ok(!existsSync(path.join(home, ".agents", "skills")));
    const settings = json(path.join(home, ".claude", "settings.json"));
    assert.equal(settings.theme, "dark");
    assert.ok(settings.hooks.PostToolUse.some((group) => group.hooks[0].command === "mine.sh"));
    assert.ok(settings.hooks.PreToolUse.some((group) => group.matcher === "mcp__core-brain__core_memory"));
    assert.equal(json(path.join(home, ".claude.json")).mcpServers["core-brain"].url, "http://127.0.0.1:7130/mcp");
    assert.ok(existsSync(path.join(home, ".claude", "agents", "ORACLE.md")));
    assert.equal(json(path.join(home, ".config", "core-brain", "config.json")).defaultClient, "claude");
    assert.match(serviceToken(home), /^[0-9a-f]{64}$/);
    assert.equal(statSync(path.join(home, ".config", "core-brain", "service-token")).mode & 0o777, 0o600);
    assert.deepEqual(keysGiven(home), [`Bearer ${serviceToken(home)}`]);
    assert.equal(statSync(path.join(home, ".claude", "settings.json")).mode & 0o777, 0o600);
    assert.ok(!readFileSync(path.join(home, ".claude.json"), "utf8").includes(serviceToken(home)));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an update with nothing new writes nothing, and keeps the answers of the install", () => {
  const home = homeWithUserSettings();
  try {
    run(home, "install", "--yes", "--clients", "opencode", "--main", "opencode");

    const output = run(home, "update");

    assert.match(output, /clients: opencode · main: opencode/);
    assert.match(output, /files to write: 0/);
    assert.match(output, /service key: kept/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an update joins a plugin config.json the user changed: the user's values and lists stay, new keys come in", () => {
  const home = homeWithUserSettings();
  try {
    run(home, "install", "--yes", "--clients", "opencode", "--main", "opencode");
    const file = path.join(home, ".config", "opencode", "plugins", "skill-gateway", "config.json");
    const shipped = json(file);
    const shippedKey = Object.keys(shipped).find((key) => key !== "sources");
    const { [shippedKey]: _dropped, ...withoutKey } = shipped;
    const mine = { ...withoutKey, sources: ["/my/skills"], mine: true };
    writeFileSync(file, JSON.stringify(mine));

    run(home, "update");
    const joined = json(file);
    assert.deepEqual(joined.sources, ["/my/skills"], "the user's list stays whole");
    assert.equal(joined.mine, true, "a key only the user has stays");
    assert.deepEqual(joined[shippedKey], shipped[shippedKey], "a shipped key the user lacked comes in");

    const output = run(home, "update");
    assert.match(output, /files to write: 0/, "a joined file with nothing new is not written again");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("reset-token makes a new key and gives it to every client; another install keeps it", () => {
  const home = homeWithUserSettings();
  try {
    run(home, "install", "--yes", "--clients", "codex,claude");
    const first = serviceToken(home);

    const output = run(home, "reset-token");
    const second = serviceToken(home);
    run(home, "install", "--yes", "--clients", "codex,claude");

    assert.match(output, /service key: renewed/);
    assert.notEqual(second, first);
    assert.equal(serviceToken(home), second);
    assert.deepEqual(keysGiven(home), [`Bearer ${second}`]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("uninstall gives back the user's own settings and keeps the memories", () => {
  const home = homeWithUserSettings();
  try {
    run(home, "install", "--yes", "--clients", "opencode,codex,claude");
    const memory = path.join(home, ".config", "core-brain", "memory.db");
    writeFileSync(memory, "records");

    run(home, "uninstall");

    assert.deepEqual(json(path.join(home, ".config", "opencode", "opencode.json")), { model: "mine", mcp: { servers: { other: { type: "remote" } } } });
    assert.equal(readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), '[model]\nname = "mine"\n\n[mcp_servers.other]\ncommand = "other"\n');
    assert.deepEqual(json(path.join(home, ".claude", "settings.json")).hooks, { PostToolUse: [{ hooks: [{ type: "command", command: "mine.sh" }] }] });
    assert.ok(!existsSync(path.join(home, ".config", "opencode", "plugins")));
    assert.ok(!existsSync(path.join(home, ".claude", "agents")));
    assert.equal(readFileSync(memory, "utf8"), "records");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the service starts the core-brain server the way Linux and macOS start a user's programs", () => {
  const settings = { node: "/usr/bin/node", server: "/opt/plugins/core-brain/mcp/http.mts", port: 7130, logDir: "/tmp" };

  const linux = serviceFor("linux", "/home/u");
  const mac = serviceFor("darwin", "/Users/u");

  assert.equal(linux.file, path.join("/home/u", ".config", "systemd", "user", "core-brain-mcp.service"));
  assert.match(linux.content(settings), /ExecStart="\/usr\/bin\/node" "\/opt\/plugins\/core-brain\/mcp\/http\.mts"/);
  assert.equal(linux.socket.file, path.join("/home/u", ".config", "systemd", "user", "core-brain-mcp.socket"));
  assert.match(linux.socket.content(settings), /\[Socket\]\nListenStream=127\.0\.0\.1:7130\n/);
  assert.match(linux.content(settings), /Requires=core-brain-mcp\.socket\nAfter=core-brain-mcp\.socket/);
  assert.equal(mac.file, path.join("/Users/u", "Library", "LaunchAgents", "org.oesc.core-brain-mcp.plist"));
  assert.match(mac.content(settings), /<key>KeepAlive<\/key><true\/>/);
  assert.equal(serviceFor("win32", "C:\\Users\\u").kind, "schtasks");
});

test("install opens with the Core Brain logo: plain text when the output is not a terminal", () => {
  const home = homeWithUserSettings();
  try {
    const output = run(home, "install", "--yes", "--clients", "claude");
    const logo = readFileSync(path.join(path.dirname(BIN), "..", "docs", "images", "logo.txt"), "utf8");
    assert.ok(output.startsWith(logo), "the logo is the first thing the user sees");
    assert.ok(!output.includes("\x1b["), "no colour codes outside a terminal");
    const { version } = JSON.parse(readFileSync(path.join(path.dirname(BIN), "..", "package.json"), "utf8"));
    assert.ok(output.slice(logo.length).trimStart().startsWith(`Core Brain v${version}`), "the version comes under the logo");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("npm run build raises the patch and keeps the plugin's VERSION equal to package.json", async () => {
  const root = path.join(path.dirname(BIN), "..");
  const { nextPatch, VERSION_FILE } = await import(path.join(root, "scripts", "build.mjs"));
  assert.equal(nextPatch("1.3.0"), "1.3.1");
  assert.equal(nextPatch("2.9.9"), "2.9.10");
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(readFileSync(VERSION_FILE, "utf8").trim(), version, "VERSION is written by the build, never by hand");
});

// Audit 2026-12-27 (hardening): the temporary file had a predictable name and was opened following
// symlinks, so a planted link made the installer write through it; new folders followed the umask.
test("an atomic write never follows a planted temporary name, and new folders are private", async () => {
  const { atomicWrite } = await import("../installer/files.mjs");
  const root = mkdtempSync(path.join(os.tmpdir(), "oesc-atomic-"));
  try {
    const victim = path.join(root, "victim.txt");
    writeFileSync(victim, "untouched");
    const folder = path.join(root, "conf");
    mkdirSync(folder);
    const { symlinkSync } = await import("node:fs");
    symlinkSync(victim, path.join(folder, `.oesc-${process.pid}-settings.json`));
    atomicWrite(path.join(folder, "settings.json"), Buffer.from("{}\n"), 0o600);
    assert.equal(readFileSync(victim, "utf8"), "untouched");
    assert.equal(readFileSync(path.join(folder, "settings.json"), "utf8"), "{}\n");
    const previous = process.umask(0o002);
    try {
      atomicWrite(path.join(root, "made", "deep", "file.json"), Buffer.from("{}\n"), 0o600);
    } finally {
      process.umask(previous);
    }
    assert.equal(statSync(path.join(root, "made")).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(root, "made", "deep")).mode & 0o777, 0o700);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Audit 2026-12-27 (hardening): paths went unescaped into commands (the Claude Code hook, the Windows task),
// so a home folder named with $(…) or a quote would become shell code when the hook ran.
test("a path that cannot sit inside double quotes is refused, not written into a command", () => {
  const parent = mkdtempSync(path.join(os.tmpdir(), "oesc-quote-"));
  try {
    const home = path.join(parent, "user$(touch pwned)");
    mkdirSync(home);
    assert.throws(() => run(home, "install", "--yes", "--clients", "claude", "--main", "claude"), /cannot be quoted/);
    assert.equal(existsSync(path.join(home, ".claude", "settings.json")), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
