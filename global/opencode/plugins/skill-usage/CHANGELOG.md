# skill-usage — changelog

## Unreleased — 2026-12-24

**Fixed:** «first seen» is recorded again. It listed only the folder `~/.config/core-brain/skills`, which
is empty when the skills live in the repositories; it now reads the skill hub's index first, like the
report (`knownSkills()` in `rules.mts`, shared by both).

## 1.2.0 — 2026-12-19

**Claude Code too:** the diary and the reminder moved to `rules.mts`, used by the OpenCode plugin and by
the core-brain MCP server, which Claude Code calls after each tool. The reminder is now just
`Skills are searchable — call skills_search before loading one`.

## 1.1.0 — 2026-12-12

**Behaviour added:** a reminder that skills are searchable.

Any action that is not using a skill restarts a clock; **30 minutes** without a search or a load means
the session may have drifted away from knowing the gateway exists, and one short line is injected:
`Skills are searchable — call skills_search before loading one`.

- **Only active sessions** are reminded (activity within the last 10 minutes): waking a session that
  has been idle for hours is noise.
- **Once per window**: after a reminder the clock restarts with it, and using a skill resets it.
- Injected through `session.synthetic`, the same channel `text-guard` uses — it lands in the session,
  not in a copy the runtime discards.

**Proof of the rule** (the pure part, no half-hour wait): `shouldRemind` answered correctly on five
cases — active and 31 min without a skill → yes; used a skill 5 min ago → no; idle for 2 h → no;
already reminded 10 min ago → no; active now and 45 min without a skill → yes.

## 1.0.0 — 2026-12-11

First version: one line per `skill` call (`at`, `session`, `skill`) and the first day each skill was
seen, plus `report.mjs`, which lists uses, last use and the never used. On by default
(`config.json` → `{"enabled": false}` turns it off).
