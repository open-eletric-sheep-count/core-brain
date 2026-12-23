# @oesc/changelog

> Part of the **OESC OpenCode plugin suite** (hub: [`core-brain`](https://github.com/open-eletric-sheep-count/core-brain) — installs everything).

**Supported hosts: OpenCode (V2), and Claude Code through the core-brain service** (`core-brain/mcp/claude-changelog.mts`: http hooks on `UserPromptSubmit` and `PostToolUse`, and the two tools on its MCP endpoint).

Tells every session, **once**, what changed in the tools and services it uses since it last looked.
Each project ships one JSON feed; this plugin reads them all from
`~/.config/opencode/changelogs.d/*.changelog-feed.json`. There is no API and no port: a feed is a file, so a notice
about a service that is down still arrives.

## Why

A session carrying an outdated instruction never thinks to ask for the news. On 2026-12-13 a session
reopened after the Jarvis renamed `voice_temporary_*` to `voice_transfer_*` kept using the old names.
The previous notices failed in three ways: one was a pointer placed in the system prompt of a single
model call (gone on the next), another delivered its whole file to every new session, and neither was
bumped when things changed.

## What it does

| when | what |
|---|---|
| each admitted prompt | per feed, the entries this session has not seen, delivered as ONE durable synthetic message starting with `[changelog]` (it stays in the transcript) |
| a tool call contains a renamed name | `` `old` was renamed to `new` `` — once per session and name; works for direct calls and inside Code Mode's `execute` |
| the agent asks | `changelog { source?, since? }` and `changelog_help { topic? }` |

**What a session is told:**
- **It has seen the feed before:** every entry newer than the version it saw.
- **Never seen:** the entries dated since the older of its creation day and today minus `recentDays`. A brand-new session hears the recent news; one reopened after weeks hears everything since it was born.
- **Cap:** at most `maxEntries` per feed (newest); the rest is one `changelog` call away.

A feed whose version went *back* (an older copy reinstalled) is followed silently. An invalid feed is
skipped and logged; it never blocks the others.

**Several instances.** OpenCode loads a plugin in several processes at once (8 per reload measured).
Every delivery is claimed first by creating a file with `wx` in `<stateDir>/claims/`: one instance
wins, so a notice never arrives eight times. Claims older than 7 days are swept.

## Feed format

One file per source, `changelogs.d/<source>.changelog-feed.json`. In each repo it lives at
`global/opencode/changelogs.d/<source>.changelog-feed.json`, so the installers that copy `global/opencode/` put it in
place with no extra step.

```json
{
  "source": "jarvis",
  "title": "Jarvis",
  "version": "2026-12-13.1",
  "entries": [
    {
      "version": "2026-12-13.1",
      "date": "2026-12-13",
      "title": "One line: what changed",
      "changes": ["One short sentence per change, written for an agent."],
      "renamed": { "voice_temporary_remove": "voice_transfer_remove" },
      "breaking": true
    }
  ]
}
```

| key | rule |
|---|---|
| `source` | `[a-z0-9][a-z0-9-]*`, equal to the file name |
| `title` | optional display name |
| `version` | `YYYY-MM-DD.N`, equal to `entries[0].version` |
| `entries` | non-empty, **newest first**, versions strictly decreasing |
| entry `version` / `date` | `YYYY-MM-DD.N` / `YYYY-MM-DD` |
| entry `title`, `changes` | non-empty string; non-empty list of non-empty strings |
| entry `renamed` | optional: old name → new name (tools, routes, paths). Give the **bare** tool name: it is matched inside `jarvis_voice_…` and `tools.jarvis.voice_…` |
| entry `breaking` | optional boolean: the old way no longer works or misleads |

**Only what changes how an agent works** goes in a feed: new, renamed or removed tools, new contracts,
rules and failure modes. The full history stays in each project's `CHANGELOG.md`.

**Changing a feed** = add an entry on top and bump `version` to it. A delivered entry is never
renumbered.

## Command line

```bash
node changelog.mts help
node changelog.mts check [file-or-folder]        # validate (default: ~/.config/opencode/changelogs.d)
node changelog.mts show [source] [--since V]     # print entries
node changelog.mts stale <feed.json> <path>...   # fails when git has a commit under <path> newer than the top entry
```

`stale` is the reminder to bump: run it before a release, or in CI, with the folders whose changes
matter to agents.

## Configuration

`config.json` beside the plugin; plugin options in `opencode.json` override it.

| key | default | meaning |
|---|---|---|
| `enabled` | `true` | `false` turns the plugin off |
| `dir` | `~/.config/opencode/changelogs.d` | where the feeds are (env `CHANGELOG_DIR` overrides) |
| `stateDir` | `~/.local/state/opencode/changelog` | `seen.json`, `claims/`, `changelog.log` (env `CHANGELOG_STATE_DIR` overrides) |
| `recentDays` | `7` | window for a session that never saw a feed |
| `maxEntries` | `5` | entries per feed in one notice |
| `renamedWarnings` | `true` | warn when a call uses a renamed name |

## Where to look

`~/.local/state/opencode/changelog/changelog.log` — `ready (…feeds=…)` at each load,
`notice delivered to <session>: source@version …`, `renamed warning to <session>: old -> new`,
`feed rejected: <file> — <problems>`.

## Test

```bash
node test/changelog.selftest.mts
```

Temp folders only, never the real home: feed rules, new vs reopened sessions, one delivery across 8
instances, a bump reaching a running session with only the new entry, the renamed warning in Code
Mode, the prompt fallback without synthetic messages, the tools, and the CLI validator.
