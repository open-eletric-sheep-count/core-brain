#!/usr/bin/env bash
# launch-ledger.sh — what happened to my dispatches? (read-only)
#
# The dispatch CALL can die (session interrupt, server restart) while the CHILD
# session keeps working. This prints the last launches in plain language, so the
# agent can tell "the call failed" from "the child is still working / already
# delivered". Written by the agent-model-guard plugin.
#
# Usage: bash ~/.config/opencode/plugins/agent-model-guard/launch-ledger.sh [N | help]
set -u
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$DIR/launch-ledger.py" "$@"
