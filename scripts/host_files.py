#!/usr/bin/env python3
"""Agents and helpers for each CLI, made from ONE neutral copy.

global/agents and global/helpers hold the text; global/hosts/<host>.json says how that CLI names things.
In the text:
  {{home}}            the CLI's configuration folder        {{host}}   its name
  {{tool:question}}   the tool's name there, in backticks   {{<key>}}  an entry of the sheet's "values"
  <!-- only: claude --> … <!-- end -->   lines for the named CLIs only (several: "opencode, claude")

An unknown mark is an error, never silently left in a prompt. A new CLI needs a new sheet, and a branch in
`header` if its agent files have another header.

  python3 scripts/host_files.py --host claude --target ~/.claude [--source OTHER/global] [--dry-run]
  python3 scripts/host_files.py --host opencode --show agents/ORACLE.md
  python3 scripts/host_files.py --host claude --show agents/ORACLE.md --append ADDENDUM.md   (a layer's own rules
                                                 glued after the file, with the same marks resolved for that CLI)
"""

import argparse
import fnmatch
import json
from pathlib import Path
import re
import sys

GLOBAL = Path(__file__).resolve().parents[1] / "global"
ONLY = re.compile(r"^<!-- only: ([\w, -]+?) -->\n(.*?)^<!-- end -->\n", re.M | re.S)
MARK = re.compile(r"\{\{([\w:]+)\}\}")


def sheet(host):
    return json.loads((GLOBAL / "hosts" / f"{host}.json").read_text(encoding="utf-8"))


def header(text, host, name):
    """The agent's header as the CLI wants it. The neutral one is OpenCode's: description and mode."""
    if host != "claude" or not text.startswith("---\n"):
        return text
    head, body = text[4:].split("\n---\n", 1)
    description = re.search(r"^description: (.*)$", head, re.M).group(1)
    return f"---\nname: {name}\ndescription: {json.dumps(description, ensure_ascii=False)}\n---\n{body}"


def render(text, host, name, data=None):
    data = data or sheet(host)

    def value(match):
        key = match.group(1)
        if key.startswith("tool:"):
            tool = key[5:]
            return f"`{data['tools'].get(tool, tool)}`"
        if key in ("home", "host"):
            return data[key]
        if key not in data["values"]:
            raise ValueError(f"{name}: no '{key}' in global/hosts/{host}.json")
        return data["values"][key]

    text = ONLY.sub(lambda m: m.group(2) if host in re.split(r"[,\s]+", m.group(1)) else "", text)
    return MARK.sub(value, text)


def host_files(host, source=GLOBAL):
    """{relative path in the CLI's folder: content} for every agent and helper of this CLI."""
    data = sheet(host)
    files = {}
    for kind in ("agents", "helpers"):
        for path in sorted((Path(source) / kind).glob("*.md")):
            if any(fnmatch.fnmatch(path.name, pattern) for pattern in data.get("skip", [])):
                continue
            text = render(path.read_text(encoding="utf-8"), host, path.name, data)
            if kind == "agents":
                text = header(text, host, path.stem)
            files[f"{data[kind]}/{path.name}"] = text.encode()
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", required=True, choices=sorted(p.stem for p in (GLOBAL / "hosts").glob("*.json")))
    parser.add_argument("--source", default=GLOBAL, help="another folder with agents/ and helpers/")
    parser.add_argument("--target", help="the CLI's folder; only what changed is written")
    parser.add_argument("--show", help="print one file instead, e.g. agents/ORACLE.md")
    parser.add_argument("--append", help="with --show: a file glued at the end, its marks resolved for the same CLI")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    files = host_files(args.host, args.source)
    if args.show:
        sys.stdout.buffer.write(files[args.show])
        if args.append:
            addendum = Path(args.append)
            text = render(addendum.read_text(encoding="utf-8"), args.host, addendum.name)
            sys.stdout.buffer.write(b"\n\n---\n\n" + text.encode())
        return
    target = Path(args.target or sheet(args.host)["home"]).expanduser()
    changed = [name for name, data in files.items() if not (target / name).is_file() or (target / name).read_bytes() != data]
    if not args.dry_run:
        for name in changed:
            (target / name).parent.mkdir(parents=True, exist_ok=True)
            (target / name).write_bytes(files[name])
    print(f"    agents and helpers: {len(files) - len(changed)} same (untouched) · {len(changed)} {'to write' if args.dry_run else 'written'}")


if __name__ == "__main__":
    main()
