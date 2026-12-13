#!/usr/bin/env python3
"""launch-ledger.py — read the launch ledger and say what happened.

The dispatch CALL can die (session interrupt, server restart) while the CHILD
session keeps working: measured 2026-09-20, one research task was dispatched 3
times while the child had ALREADY written its report to disk. This turns
`~/.local/state/opencode/launches.jsonl` (written by the agent-model-guard plugin)
into a plain-language trace, so "cancelled" is never mistaken for "nothing was
produced".

Usage: python3 launch-ledger.py [N]      (default: last 40 entries)
Exit:  0 always (read-only diagnostic).
"""
import json
import os
import sys

LEDGER = os.path.join(os.path.expanduser("~"), ".local", "state", "opencode",
                      "launches.jsonl")
DIED = ("   <-- the CALL died; the CHILD may have continued — check the "
        "artifact BEFORE re-dispatching")
NO_CHILD = "   <-- refused by the guard: NO child was created"


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 40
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
