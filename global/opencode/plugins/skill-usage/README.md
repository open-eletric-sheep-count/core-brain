# skill-usage

Records which skills are really used on this machine, so the USER can delete the ones he never uses.

Why it is written here instead of installed from GitHub: every ready-made tool was refused for
supply-chain and prompt-injection risk, and the two that were tried gave false numbers — «installed
on» was the `SKILL.md` mtime (rewritten by the sync, so a skill used yesterday showed the sync date),
and usage was reconstructed from `opencode.db`, which does not hold every call.

## What it records

| File | Content |
|---|---|
| `~/.local/state/opencode/skill-usage.jsonl` | one line per call: `{at, session, skill}` |
| `~/.local/state/opencode/skill-first-seen.json` | `{skill: "YYYY-MM-DD"}` — the first day the folder was seen |

Append-only, no database, no network, no dependency. The first-seen date is the only honest
«installed on» this machine can know: the file's own date belongs to whichever sync touched it last.

## Report

```bash
node report.mjs            # table: skill · first seen · uses · last used, plus the never used
node report.mjs --json     # the same, machine-readable
node report.mjs --skills ~/.config/opencode/skills
```

## Configuration

`config.json` in this folder, a single switch:

```json
{ "enabled": true }
```

**On by default** (the USER's suggestion, 2026-12-12): knowing what is used is what lets him delete
what is not. Only an explicit `false` turns it off; a missing or broken file never silences it.

## Reminder — skills are searchable

Any action that is not using a skill restarts a clock. **30 minutes** without a search or a load, in a
session that is **active** (activity within the last 10 minutes), and the plugin injects one short line:
`Skills are searchable — call skills_search before loading one`.

- Using a skill resets the clock, and a reminder restarts it with it — **once per window**, never a nag.
- An idle session is not woken: a reminder nobody is there to read is noise.
- It rides `session.synthetic`, the channel the host actually delivers into the session.

## Claude Code: the same diary and the same reminder

`rules.mts` holds what is decided (diary, clock, text); `index.ts` is only the OpenCode side. Claude Code
calls the core-brain server after each tool (`http://127.0.0.1:7130/hook/claude`, registered by
`global/claude/install-global.sh`): a loaded skill enters the same diary, under the Claude session's id,
and the answer carries the reminder when it is due. There is no timer there: a session that uses a tool
is active by definition. A subagent's skills are recorded, but it is not reminded.

## Installed by

`core-brain`'s installer copies `global/opencode/` (this folder included) into the mirror, so the
plugin is there after an install — and it travels with the same layer the memory does. The data it
writes is backed up with the memory database (see `backup_skill_usage` in the taulukko installer).

## Contract

- The plugin hooks `execute.before` and only reacts to the `skill` tool; the skill id is read from
  whichever of `name`, `id`, `skill`, `skillId` the engine used.
- It never throws into the tool call: a diary that breaks the work is worse than no diary.
- It never writes outside `~/.local/state/opencode/`.

## Not done here

Installing. The plugin lives in this repository; the USER copies it into the mirror
(`~/.config/opencode/plugins/`). No agent writes into that folder.
