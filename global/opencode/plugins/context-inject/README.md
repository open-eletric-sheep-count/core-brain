# @oesc/context-inject

> Part of the **OESC OpenCode plugin suite** (hub: [`core-brain`](https://github.com/open-eletric-sheep-count/core-brain) — installs everything). Standalone: `opencode2 plugin add @oesc/context-inject`.

OpenCode V2 plugin: injects configured files into sessions — project rules at
the true start of a session (its first admitted prompt ever) and a
re-injection after a completed compaction. Per-agent configuration.

Part of the OESC OpenCode suite.

## Behavior

- `session.created` — fires only when the durable session log shows NO user
  message and NO compaction control (genuine first prompt of a new session);
  resumed sessions never re-inject.
- `session.compacted` — fires on the first admitted prompt after a completed
  compaction. Both decisions are derived from the durable session log: no
  in-memory state, so behavior survives service restarts and instance reloads.
- Injected content is delivered as a **synthetic transcript message**
  (`ctx.session.synthetic`); only when that API is unavailable does it fall back
  to prepending the block to the admitted prompt text.

## Agent changelog (pushed once per version)

`AGENT_CHANGELOG.md` sits next to this plugin. Its **first line carries the
version**:

```md
<!-- version: 2026-12-01.1 -->
```

On every admitted prompt the plugin reads that file and compares the version with
the one the session was already served (`~/.local/state/opencode/context-inject/changelog.json`,
sessionID → version). When they differ, the body is delivered **once**, as a
synthetic message prefixed `[agent-changelog] v<version>`, and the session is
recorded as served.

**Why it is pushed and not offered.** A session carrying an outdated
instruction never thinks to ask for the news. Measured 2026-11-30: three sessions
concluded that `core_memory` had disappeared and stopped writing memory, because
the how-to they had been given at birth said the tool lived inside `execute`. The
changelog reaches those sessions on their next prompt, with no new session and no
one re-explaining anything.

- **Cost.** A small file read per prompt; the delivery itself happens once per
  version, per session.
- **Editing rule.** Change the body → **bump the version**, otherwise nothing is
  re-delivered. A file with no version line is ignored on purpose.
- **What belongs here.** Only what changes how an agent must work: new tools,
  new rules, paradigm changes — newest first. Full history stays in `CHANGELOG.md`.

## Configuration

`config.json`:

```json
{
  "logging": { "enabled": true },
  "log_path": "~/.local/share/opencode-context-inject/output.txt",
  "injections": {
    "agents": {
      "ORACLE": {
        "session.created": ["TODO_TOOL_HOWTO.md"],
        "session.compacted": ["TODO_TOOL_HOWTO.md"]
      }
    }
  }
}
```

- `injections.agents.<AGENT>.<event>` — file lists; the reserved `ALL` key
  feeds every session; other keys match the session agent exactly.
- Relative entries resolve against the plugin directory; `/...` entries are
  used as-is; duplicates (by resolved path) inject once per event, `ALL` first.
- Config resolution: `options.configPath` (plugin options in
  `opencode.json(c)`) → `<pluginDir>/config.json`. With neither, nothing is
  injected (a warning is logged).
- `log_path` defaults to `~/.local/share/opencode-context-inject/output.txt`.

## Install

Local (dev distribution):

```bash
core-brain/global/opencode/install-global.sh
```

From npm (published package):

```bash
opencode2 plugin add @oesc/context-inject
```

Or via `opencode.json(c)`, pointing at your config file:

```jsonc
{
  "plugins": [
    {
      "package": "@oesc/context-inject",
      "options": { "configPath": "~/.config/opencode/context-inject.config.json" }
    }
  ]
}
```

## Check

```bash
cd global/opencode/plugins/context-inject && ./check.sh
```

Import smoke check (node native TS) + typecheck (uses `tsc` when available,
else `npx typescript@5.9.2`). **Single-folder layout**: this directory is
both the source and the distribution artifact — the installer copies it
as-is, no build/copy step. `npm publish` also runs from here (`files`:
`index.ts` + `README.md`; `config.json` and the injected markdown stay out
of the package).
