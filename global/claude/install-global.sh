#!/usr/bin/env bash
#
# install-global.sh — installs the core-brain layer for Claude Code.
#
# What it brings:
#   the agents and helpers (global/agents, global/helpers, written for Claude Code by installer/host-files.mjs)
#   in ~/.claude/agents and ~/.claude/helpers. ORACLE is an agent like the others: start it when you want
#   it with `claude --agent ORACLE`; ordinary sessions do not change.
#   service core-brain-mcp (systemd, user)  the core-brain MCP server, always on, at 127.0.0.1:7130; the
#   socket core-brain-mcp.socket holds that port, so it stays taken while the service restarts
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
#   the service key (~/.config/core-brain/service-token, readable only by you): the hooks carry it and the
#   MCP entry reads it through hooks/core-brain-headers.mjs. On a terminal the install asks whether to make a
#   new one; `npx @oesc/core-brain reset-token` makes one at any time.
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

if ! command -v node >/dev/null; then
  echo "    WARN: node not found — nothing installed." >&2
  exit 0
fi

node "$REPO_PLUGINS/../../../installer/host-files.mjs" --host claude --target "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" ||
  echo "    WARN: agents and helpers not installed." >&2

# The service and the socket that holds its port: the npm installer's own code (installer/service.mjs).
# PATH is this shell's: systemd does not read ~/.bashrc, where node (nvm) usually enters it.
if command -v systemctl >/dev/null; then
  if PLUGINS="$PLUGINS" PORT="$PORT" node --input-type=module -e '
    const { installService } = await import(process.argv[1]);
    const { status } = installService({ platform: "linux", home: process.env.HOME, node: process.execPath,
      pluginsDir: process.env.PLUGINS, port: Number(process.env.PORT), logDir: process.env.HOME, dryRun: false });
    console.log(`    service: ${status}`);' "$REPO_PLUGINS/../../../installer/service.mjs"; then :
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
cmp -s "$HERE/hooks/core-brain-headers.mjs" "$SETTINGS_DIR/hooks/core-brain/core-brain-headers.mjs" ||
  cp "$HERE/hooks/core-brain-headers.mjs" "$SETTINGS_DIR/hooks/core-brain/core-brain-headers.mjs"
# The service key, the hooks and the MCP entry: the npm installer's own code (installer/claude-layer.mjs).
NO_CLI=""
command -v claude >/dev/null || NO_CLI="--no-cli"
node "$REPO_PLUGINS/../../../installer/claude-layer.mjs" --claude "$SETTINGS_DIR" \
  --memory-home "${CORE_BRAIN_HOME:-$HOME/.config/core-brain}" --port "$PORT" --inject "node \"$INJECT\"" $NO_CLI ||
  echo "    WARN: core-brain hooks, key or MCP entry not installed." >&2
