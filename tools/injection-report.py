#!/usr/bin/env python3
"""Report what the memory layer injected into one session.

Reads the injection log written by the core-brain plugin and joins every
injected memory with its row in memory.db, so the block position, the log
score, the database row and the database score sit side by side.

Usage:
  injection-report.py --title injection-test
  injection-report.py --session ses_xxx --limit 2
"""

import argparse
import os
import re
import sqlite3
import sys

HOME = os.path.expanduser("~")
DEFAULT_LOG = f"{HOME}/.config/core-brain/logs/injection.log"
DEFAULT_DB = f"{HOME}/.config/core-brain/memory.db"
DEFAULT_OPENCODE = f"{HOME}/.local/share/opencode/opencode.db"

HEADER = re.compile(r"^(\S+) inject session=(\S+) agent=(\S+) hook=(\S+) memories=(\d+)(?: note=(\S+))?")
MEMORY = re.compile(
    r"^(\S+) memory session=\S+ agent=\S+ hook=\S+ position=(\d+) scope=(\S+) kind=(\S+) id=(\S+) score=(\S+) text=\"(.*)\"$"
)


def session_by_title(opencode_db: str, title: str) -> list[tuple[str, str, str]]:
    query = "select id, coalesce(title,''), coalesce(agent,'-') from session_v2 where lower(title) like ?"
    with sqlite3.connect(f"file:{opencode_db}?mode=ro", uri=True) as con:
        return con.execute(query, (f"%{title.lower()}%",)).fetchall()


def collect(log_path: str, session_id: str) -> list[dict]:
    blocks: list[dict] = []
    with open(log_path, encoding="utf-8", errors="replace") as handle:
        for line in handle:
            head = HEADER.match(line)
            if head and head.group(2) == session_id:
                blocks.append(
                    {
                        "time": head.group(1),
                        "agent": head.group(3),
                        "hook": head.group(4),
                        "declared": int(head.group(5)),
                        "note": head.group(6),
                        "memories": [],
                    }
                )
                continue
            row = MEMORY.match(line)
            if row and blocks:
                blocks[-1]["memories"].append(
                    {
                        "position": int(row.group(2)),
                        "scope": row.group(3),
                        "kind": row.group(4),
                        "id": row.group(5),
                        "log_score": row.group(6),
                        "text": row.group(7),
                    }
                )
    return blocks


def database_rows(db_path: str, ids: list[str]) -> dict[str, tuple]:
    if not ids:
        return {}
    marks = ",".join("?" * len(ids))
    query = (
        f"select rowid, id, score, coalesce(real,1), coalesce(agent,'-'), coalesce(scope,'-'), "
        f"coalesce(created_at,'-') from memories where id in ({marks})"
    )
    with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as con:
        return {row[1]: row for row in con.execute(query, ids)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--title")
    parser.add_argument("--session")
    parser.add_argument("--limit", type=int, default=0, help="number of injections to print (0 = all)")
    parser.add_argument("--log", default=DEFAULT_LOG)
    parser.add_argument("--db", default=DEFAULT_DB)
    parser.add_argument("--opencode-db", default=DEFAULT_OPENCODE)
    args = parser.parse_args()

    if args.session:
        session_id, title, agent = args.session, "(given by id)", "-"
    elif args.title:
        hits = session_by_title(args.opencode_db, args.title)
        if len(hits) != 1:
            print(f"sessions matching '{args.title}': {len(hits)} -> need exactly one")
            for hit in hits:
                print("  ", hit)
            return 1
        session_id, title, agent = hits[0]
    else:
        parser.error("pass --title or --session")

    blocks = collect(args.log, session_id)
    print(f"session={session_id} title={title} agent={agent} injections={len(blocks)}")

    total = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True).execute("select count(*) from memories").fetchone()[0]
    print(f"memories in database: {total}")

    shown = blocks[: args.limit] if args.limit else blocks
    for index, block in enumerate(shown, start=1):
        print(f"\n[{index}] {block['time']} agent={block['agent']} hook={block['hook']} memories={block['declared']} note={block['note'] or '-'}")
        rows = database_rows(args.db, [m["id"] for m in block["memories"]])
        print(f"{'pos':>3} {'scope':<6} {'kind':<11} {'id':<22} {'log':>4} {'dbpos':>7} {'dbscore':>7} {'created':<11} text")
        for memory in block["memories"]:
            row = rows.get(memory["id"])
            db_pos, db_score, created = (row[0], row[2], row[6][:10]) if row else ("-", "-", "-")
            print(
                f"{memory['position']:>3} {memory['scope']:<6} {memory['kind']:<11} {memory['id']:<22} "
                f"{memory['log_score']:>4} {db_pos:>7} {db_score:>7} {created:<11} {memory['text'][:70]}"
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
