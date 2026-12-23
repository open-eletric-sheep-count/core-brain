#!/usr/bin/env bash
#
# install-global.sh — installs the core-brain layer for Claude Code.
#
# What it brings:
#   the agents and helpers (global/agents, global/helpers, written for Claude Code by scripts/host_files.py)
#   in ~/.claude/agents and ~/.claude/helpers. ORACLE is an agent like the others: start it when you want
#   it with `claude --agent ORACLE`; ordinary sessions do not change.
#   service core-brain-mcp (systemd, user)  the core-brain MCP server, always on, at 127.0.0.1:7130
#   MCP server "core-brain" in Claude Code's user scope, pointing at it: every project gets the skill
#   search (skills_search, skills_load, skills_help), and the server's own instructions tell the agent
#   when to use it.
#   a PostToolUse hook of type "http" in ~/.claude/settings.json: after each tool Claude Code tells the
#   server, which keeps the diary of used skills and, after half an hour without any, answers with the
#   reminder that skills are searchable. With the server down, work goes on without it.
#   http hooks for the changelog (UserPromptSubmit, PostToolUse): each session is told, once, what changed
#   in the tools it uses (the feeds in ~/.config/opencode/changelogs.d), and the new name when a call used
#   an old one; the tools changelog and changelog_help come with the MCP server.
#   hooks/context-inject.mts, at session and subagent start and after a compaction: puts the files listed in
#   ~/.claude/context-inject.json in front of the agent. The list starts empty and is never overwritten.
#
# The server runs from the installed OpenCode plugins (they carry this machine's configuration); without
# them it runs from this repository. The port is CORE_BRAIN_MCP_PORT (default 7130).
#
# Usage: bash global/claude/install-global.sh     (idempotent; other MCP servers and hooks stay as they are)
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_PLUGINS="$(cd "$HERE/../opencode/plugins" && pwd)"
PLUGINS="${OPENCODE_CONFIG_DIR:-$HOME/.config/opencode}/plugins"
[ -f "$PLUGINS/core-brain/mcp/http.mts" ] && [ -f "$PLUGINS/skill-gateway/tools.mts" ] || PLUGINS="$REPO_PLUGINS"
PORT="${CORE_BRAIN_MCP_PORT:-7130}"
URL="http://127.0.0.1:$PORT/mcp"

echo "==> core-brain Claude Code layer: $PLUGINS"

if command -v python3 >/dev/null; then
  python3 "$REPO_PLUGINS/../../../scripts/host_files.py" --host claude --target "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" ||
    echo "    WARN: agents and helpers not installed." >&2
else
  echo "    WARN: python3 not found — agents and helpers not installed." >&2
fi

if ! command -v node >/dev/null; then
  echo "    WARN: node not found — nothing installed." >&2
  exit 0
fi

# The service. PATH is this shell's: systemd does not read ~/.bashrc, where node (nvm) usually enters it.
if command -v systemctl >/dev/null; then
  UNIT="$HOME/.config/systemd/user/core-brain-mcp.service"
  mkdir -p "$(dirname "$UNIT")"
  cat > "$UNIT.tmp" <<UNIT_END
[Unit]
Description=core-brain MCP server (skills for every agent CLI)

[Service]
Environment="PATH=$PATH"
Environment=CORE_BRAIN_MCP_PORT=$PORT
ExecStart=/usr/bin/env node "$PLUGINS/core-brain/mcp/http.mts"
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT_END
  if cmp -s "$UNIT.tmp" "$UNIT"; then rm "$UNIT.tmp"; state="untouched"; else mv "$UNIT.tmp" "$UNIT"; state="written"; fi
  if systemctl --user daemon-reload && systemctl --user enable --quiet core-brain-mcp.service &&
     systemctl --user restart core-brain-mcp.service; then
    echo "    service: core-brain-mcp $state, running at $URL"
  else
    echo "    WARN: core-brain-mcp could not be started (systemctl --user status core-brain-mcp)" >&2
  fi
else
  echo "    WARN: systemd not found — keep this running yourself: node $PLUGINS/core-brain/mcp/http.mts" >&2
fi

# The hooks. An earlier registration (another port or path) is replaced; the file is rewritten only when it
# changes.
SETTINGS_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
mkdir -p "$SETTINGS_DIR/hooks/core-brain"
cmp -s "$HERE/hooks/context-inject.mts" "$SETTINGS_DIR/hooks/core-brain/context-inject.mts" ||
  cp "$HERE/hooks/context-inject.mts" "$SETTINGS_DIR/hooks/core-brain/context-inject.mts"
[ -f "$SETTINGS_DIR/context-inject.json" ] || cp "$HERE/context-inject.json" "$SETTINGS_DIR/context-inject.json"
INJECT='$HOME/.claude/hooks/core-brain/context-inject.mts'
[ "$SETTINGS_DIR" = "$HOME/.claude" ] || INJECT="$SETTINGS_DIR/hooks/core-brain/context-inject.mts"
INJECT="node \"$INJECT\"" SETTINGS="$SETTINGS_DIR/settings.json" HOOK="http://127.0.0.1:$PORT/hook/claude" node --input-type=module - <<'JS'
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const path = process.env.SETTINGS;
const settings = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
const before = JSON.stringify(settings);
const ours = (hook) => /^http:\/\/127\.0\.0\.1:\d+\/hook\/claude$/.test(hook.url ?? "");
const all = settings.hooks?.PostToolUse ?? [];
if (!all.some((group) => (group.hooks ?? []).some((hook) => hook.url === process.env.HOOK))) {
  const groups = all
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !ours(hook)) }))
    .filter((group) => group.hooks.length > 0);
  groups.push({ hooks: [{ type: "http", url: process.env.HOOK, timeout: 5 }] });
  settings.hooks = { ...settings.hooks, PostToolUse: groups };
}
for (const event of ["SessionStart", "SubagentStart"]) {
  const groups = settings.hooks?.[event] ?? [];
  if (groups.some((group) => (group.hooks ?? []).some((hook) => hook.command === process.env.INJECT))) continue;
  const others = groups
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !/core-brain\/context-inject\.mts/.test(hook.command ?? "")) }))
    .filter((group) => group.hooks.length > 0);
  settings.hooks = { ...settings.hooks, [event]: [...others, { hooks: [{ type: "command", command: process.env.INJECT, timeout: 10 }] }] };
}
// The memory (claude-memory.mts in the service): the block at the start and after a compaction, learning from
// the prompts and from what a compaction discards, and the caller written into core_memory's input.
const memoryUrl = process.env.HOOK + "/memory";
const isMemory = (hook) => /^http:\/\/127\.0\.0\.1:\d+\/hook\/claude\/memory$/.test(hook.url ?? "");
const memoryHooks = {
  SessionStart: {}, SubagentStart: {}, UserPromptSubmit: {}, PreCompact: {},
  PreToolUse: { matcher: "mcp__core-brain__core_memory" },
};
for (const [event, extra] of Object.entries(memoryHooks)) {
  const groups = settings.hooks?.[event] ?? [];
  if (groups.some((group) => group.matcher === extra.matcher && (group.hooks ?? []).some((hook) => hook.url === memoryUrl))) continue;
  const others = groups
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !isMemory(hook)) }))
    .filter((group) => group.hooks.length > 0);
  settings.hooks = { ...settings.hooks, [event]: [...others, { ...extra, hooks: [{ type: "http", url: memoryUrl, timeout: 10 }] }] };
}
// The changelog (claude-changelog.mts in the service): the entries a session has not seen, on its prompt, and
// the new name when a call used an old one.
const changelogUrl = process.env.HOOK + "/changelog";
const isChangelog = (hook) => /^http:\/\/127\.0\.0\.1:\d+\/hook\/claude\/changelog$/.test(hook.url ?? "");
for (const event of ["UserPromptSubmit", "PostToolUse"]) {
  const groups = settings.hooks?.[event] ?? [];
  if (groups.some((group) => (group.hooks ?? []).some((hook) => hook.url === changelogUrl))) continue;
  const others = groups
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !isChangelog(hook)) }))
    .filter((group) => group.hooks.length > 0);
  settings.hooks = { ...settings.hooks, [event]: [...others, { hooks: [{ type: "http", url: changelogUrl, timeout: 5 }] }] };
}
if (JSON.stringify(settings) === before) {
  console.log("    hooks: already registered (untouched)");
} else {
  writeFileSync(path + ".tmp", JSON.stringify(settings, null, 2) + "\n");
  renameSync(path + ".tmp", path);
  console.log(`    hooks: registered in ${path}`);
}
JS

# The registration, written only when it differs.
if ! command -v claude >/dev/null; then
  echo "    WARN: claude CLI not found in PATH — MCP server not registered." >&2
  exit 0
fi
current="$(CLAUDE_JSON="${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json" node -e '
  try { const s = JSON.parse(require("fs").readFileSync(process.env.CLAUDE_JSON, "utf8")).mcpServers["core-brain"];
        process.stdout.write(`${s.type} ${s.url}`); } catch {}')"
if [ "$current" = "http $URL" ]; then
  echo "    mcp: core-brain already registered (untouched)"
else
  claude mcp remove -s user core-brain >/dev/null 2>&1 || true
  claude mcp add-json -s user core-brain "{\"type\":\"http\",\"url\":\"$URL\"}" >/dev/null
  echo "    mcp: core-brain registered in the user scope"
fi
