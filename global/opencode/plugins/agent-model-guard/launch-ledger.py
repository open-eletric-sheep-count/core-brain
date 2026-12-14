#!/usr/bin/env python3
"""launch-ledger.py — read the launch ledger and say what happened.

The dispatch CALL can die (session interrupt, server restart) while the CHILD
session keeps working: measured 2026-09-20, one research task was dispatched 3
times while the child had ALREADY written its report to disk. This turns
`~/.local/state/opencode/launches.jsonl` (written by the agent-model-guard plugin)
into a plain-language trace, so "cancelled" is never mistaken for "nothing was
produced".

Usage: python3 launch-ledger.py [N]      (default: last 40 entries)
       python3 launch-ledger.py help     (also --help, -h: the manual)
Exit:  0 (read-only diagnostic); 2 when N is not a positive integer.
"""
import json
import os
import sys

LEDGER = os.path.join(os.path.expanduser("~"), ".local", "state", "opencode",
                      "launches.jsonl")
DIED = ("   <-- the CALL died; the CHILD may have continued — check the "
        "artifact BEFORE re-dispatching")
NO_CHILD = "   <-- refused by the guard: NO child was created"


DEFAULT_N = 40


def help_text():
    here = os.path.dirname(os.path.abspath(__file__))
    script = os.path.join(here, "launch-ledger.sh")
    if os.path.isfile(LEDGER):
        with open(LEDGER, encoding="utf-8") as fh:
            count = sum(1 for line in fh if line.strip())
        state = f"{count} entries"
    else:
        state = "does not exist yet"
    return "\n".join([
        "LAUNCH-LEDGER — what happened to my dispatches, in plain language (read-only).",
        "",
        "What it does",
        "  Prints the last launches the agent-model-guard plugin recorded, so a CALL that died is told apart",
        "  from a CHILD that kept working, and a launch the guard refused (no child) from one that failed.",
        "",
        "When it runs",
        "  - only when invoked — after a dispatch returned error/cancelled, BEFORE re-dispatching.",
        "",
        "Configured now",
        f"  ledger file            {LEDGER} ({state})",
        f"  entries shown          last {DEFAULT_N} unless N is given",
        "",
        "Accepted commands",
        f"  bash {script}         the last {DEFAULT_N} entries",
        f"  bash {script} <N>     the last N entries",
        f"  bash {script} help    this text (also --help, -h)",
        "",
        "Where it is configured",
        f"  {LEDGER} — written by the agent-model-guard plugin; nothing to set here.",
        f"  {os.path.join(here, 'guard.mts')} help — the guard's own limits and config.",
        "",
        "Where to look",
        f"  {LEDGER} — one JSON object per line: launch_evaluated, refused, returned, stale.",
        "  Output lines: DISPATCH (a launch was seen), REFUSED (by the guard: NO child was created),",
        "  RETURN (the call came back; error/cancelled = the CALL died, the CHILD may have continued),",
        "  STALE (the call never came back).",
        "",
        "When it is refused",
        "  N that is not a positive integer: exit 2, nothing printed but the reason. It never writes.",
    ])


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else None
    if arg in ("help", "--help", "-h"):
        print(help_text())
        return 0
    try:
        n = int(arg) if arg is not None else DEFAULT_N
        if n < 1:
            raise ValueError
    except ValueError:
        print(f"launch-ledger: N must be a positive integer, got {arg!r} (see: launch-ledger.sh help)", file=sys.stderr)
        return 2
    if not os.path.isfile(LEDGER):
        print(f"no launch ledger yet ({LEDGER} does not exist)")
        return 0
    with open(LEDGER, encoding="utf-8") as fh:
        lines = fh.readlines()[-n:]
    entries = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except Exception:
            continue
    refused = {e.get("call") for e in entries if e.get("kind") == "refused"}
    for e in entries:
        ts = (e.get("ts") or "")[11:19]
        kind = e.get("kind")
        if kind == "launch_evaluated":
            print(f"{ts}  DISPATCH  -> {e.get('target', '?')}"
                  f"   caller={e.get('caller_agent') or '?'}"
                  f" local={e.get('local')}")
        elif kind == "refused":
            print(f"{ts}  REFUSED   -> {e.get('target', '?')}"
                  f"   {e.get('reason')} limit on {e.get('engine')}{NO_CHILD}")
        elif kind == "returned":
            status = e.get("status")
            if e.get("call") in refused:
                tail = NO_CHILD
            elif status not in ("completed", "unknown", None):
                tail = DIED
            else:
                tail = ""
            print(f"{ts}  RETURN    tool={e.get('tool')} status={status}{tail}")
        elif kind == "stale":
            print(f"{ts}  STALE     -> {e.get('target', '?')} (never came back)")
        else:
            print(f"{ts}  {kind}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
