# crontab

The machine's **single clock**: a list of schedules, each one firing when its interval is due. A
schedule is one of two kinds — a **prompt** fired into a fresh OpenCode session, or a **script** run on
this machine with no session at all.

It exists on its own so the mechanism can be tested without memory, dreams or any other feature
attached (USER, 2026-11-18), and — since 2026-12-12 — so **no other plugin carries its own timer**: a
plugin that needs something done on a rhythm declares a schedule here. One timer, many users.

## Like Claude Code's CronCreate, but kept

A schedule may say **when** with `cron` (5 fields, local time, the expression of Claude Code's
`CronCreate`) instead of an interval, and `recurring: false` makes it run once and leave the config. A new
cron schedule waits for its next matching minute. `client: "claude"` runs the prompt with
`claude -p <prompt> [--agent A]` in `cwd` (default: the home; timeout 3600 s) instead of an OpenCode
session; its exit goes to `sessions.log`. Unlike CronCreate, a schedule survives every session and
restart, never expires, and runs on this machine.

**Tools** (served by the core-brain service, so OpenCode and Claude Code both have them):
`crontab_create { cron, prompt, recurring?, client?, agent?, … }`, `crontab_list`, `crontab_update { id, … }`,
`crontab_delete { id }`, `crontab_run { id }`, `crontab_help` — `mcp/crontab-tools.mts`.

**Which file.** This plugin ships with no schedules. An install keeps its own file and points the core-brain
config at it: `"crontab": { "configFile": "<path>" }` in `~/.config/core-brain/config.json` (or
`CRONTAB_CONFIG`). That file then replaces the plugin's `config.json`, and it is the one the tools edit;
without it the tools only read, since the plugin's own file is overwritten by the next install.

## Who keeps the clock

The **core-brain service** (`core-brain-mcp`, always on) whenever it runs, so the clock ticks with every CLI
closed. On each tick it stamps `~/.local/state/opencode/crontab/clock.json`; while that stamp is less than
two minutes old, the timer inside OpenCode does nothing. Without the service, or if it stops, OpenCode keeps
the clock as before. One of them at a time, never both.

A `prompt` still opens an **OpenCode** session, so OpenCode must be running for it. When it is not, the
attempt is recorded and tried again on the next interval.

## Config

`config.json` next to this file:

```json
{
  "enabled": false,
  "tickSeconds": 30,
  "schedulerPrefixes": ["dream-", "session-", "crontab:"],
  "schedules": [
    { "id": "test-ok", "type": "prompt", "everySeconds": 60, "enabled": false,
      "title": "dream-{timestamp}",
      "prompt": "Answer with the single word OK. Do not use tools." },
    { "id": "skills-index", "type": "script", "everySeconds": 30, "enabled": false,
      "command": "node skill-gateway.mts build",
      "cwd": "../skill-gateway",
      "timeoutSeconds": 45 }
  ]
}
```

- **`enabled`** — master switch, **off by default**; a schedule fires only when this and the entry's
  own `enabled` are true.
- **`tickSeconds`** — how often the due check runs (floor 5, default 30). **The config is re-read on
  every tick**, so enabling a schedule works without restarting the host.
- **`type`** — `prompt` (default when absent, so every existing entry keeps working) or `script`.
- **`everySeconds`** — interval counted from the last run (state file), not from boot. **Seconds, not
  minutes**: a rescan of a folder every 30 seconds has no minutes to express itself in.
  `everyMinutes` still works and is converted (×60) when `everySeconds` is absent.
- **`prompt`** — for `type: "prompt"`: the text handed to the session.
- **`command`** — for `type: "script"`: the command line, run through the shell.
- **`cwd`** — for `type: "script"`: where it runs. Absent = this plugin's own folder; a relative path is
  relative to this plugin's folder (`../skill-gateway` = the sibling plugin, wherever OpenCode is
  installed); `~/…` is the home of whoever runs OpenCode. Write relative paths in a shared config.
- **`timeoutSeconds`** — for `type: "script"`: killed after this long, default 60. A script slower than
  its interval is never started twice at once; the overlapping run is skipped and logged.
- **`env`** (per schedule, optional) — for `client: "claude"`: names of service variables `claude -p`
  also receives, e.g. `["CONTAS_MCP_TOKEN"]`; names only, the values come from the service. Without it,
  `claude -p` gets only the basics (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_*`, `TERM`,
  `TZ`, `TMPDIR`, `XDG_*`, `DISPLAY`, `WAYLAND_DISPLAY`) and Claude's own `ANTHROPIC_*` and `CLAUDE_*`.
  Scripts still get the whole environment: their command is the user's own.
- **`minIdleHours`** (per schedule, optional) — a pass that would fire before the machine has rested
  this long creates **no session**: it records the attempt and logs `skipped`, so it is re-evaluated
  on the next interval, never on every tick. Absent or 0 = no gate.
- **`onlyIf`** (per schedule, optional) — for `type: "prompt"`: a command run (in `cwd`) right before the
  session would be created. **Exit code 1 means "not now"**: no session, and what it printed goes to the log.
  Any other result lets the prompt go, a broken command included. The dream uses
  `node ../core-brain/mcp/dream-ready.mts ORACLE`, which says no when dreams are off or today's are done.
- **`agent`** (per schedule, optional) — the agent the session is created with. **Set it whenever the
  prompt's tooling resolves the caller by the session record**: a session created through the API
  without this field carries no `agent`, and the call is refused (measured 2026-11-27: the dream was
  refused with `core-brain could not resolve the running agent`, while the messages themselves were
  all from ORACLE). Absent = the app's default agent, unrecorded.
- **`sessionRetentionDays`** (top level, optional) — the scheduler's **own** sessions (titles matching
  `schedulerPrefixes`) older than this many days are deleted through `DELETE /api/session/{id}`,
  swept at most once an hour. Absent or 0 = no backstop. A session of the USER is never touched,
  however old it is.
- **`schedulerPrefixes`** — titles that mark a session as the scheduler's own. They are **excluded
  from the idle measurement**, otherwise a dream session would reset the clock it was triggered by.
- **`title`** — template; `{timestamp}` becomes `YYYYMMDD-HHMM`, so the default name is
  `dream-20261118-1632`.
- **`prompt`** — the text handed to the session. Placeholders: **`{idleHours}`** (hours since the
  USER's last activity, one decimal) and **`{timestamp}`**.

## A finished session does not survive its pass

Always on — it is the plugin's default, with no switch in `config.json`.

1. every minute the plugin lists the sessions and elects the ones **it created** (title matching
   `schedulerPrefixes`) that have **finished**: `time.idle` set, no `time.busy` after it, and at least
   **30 min** since that idle mark. This is **not** a limit on the pass — while the agent works,
   `time.busy` keeps moving past `time.idle`, so a session running 5 minutes or 5 hours is never a
   candidate. The window starts counting only after the last turn ended, and gives a pass room to
   pause between turns (a background synthesis, a slow tool) without being cut;
2. it reads the tail of the session and keeps two things: the **errors** it hit — a tool result whose
   status is `error` or whose text starts with `ERROR`, **and** a failure carried by the message
   itself (`error` on an assistant message, which is where a dead provider lands: `ECONNREFUSED`,
   `502`) — and the **last thing it said**;
3. it writes **one line** to `~/.local/state/opencode/crontab/sessions.log` **before** deleting:

   ```
   2026-11-28T09:16:04.747Z | dream-20261128-0700 | ses_ddf0b82fdffeYY2JaV9woCBDSf | 10m 12s | outcome=succeeded | errors=1 | deleted=yes | ERROR: core-brain could not resolve the running agent for this session; nothing was read or written.
   ```

4. it deletes the session through `DELETE /api/session/{id}` (204, or 404 = already gone).

**Why the log comes first.** The transcript is deleted, so the log is the only copy of what the pass
judged. The line is written before the delete; if the delete fails the line stays with
`deleted=no`, and if the log cannot be written the session is still deleted and the failure is
reported on the console — a finished pass is never kept alive by a broken log.

**What this never touches:** a session whose title is not one of `schedulerPrefixes` (the USER's own),
a session still running, and a session that never reached an idle mark. `sessionRetentionDays` stays
as the backstop for a session that never finishes.

## State

`~/.local/state/opencode/crontab/state.json` — `{ "<id>": "<ISO instant of the last run>" }`.

`~/.local/state/opencode/crontab/sessions.log` — one line per finished pass (see above).

## How a run works

1. the timer asks which schedules are due;
2. it lists the sessions to measure idle (the scheduler's own are filtered out); the last use of Claude
   Code on this machine counts too (the newest file in `~/.claude/projects`);
3. `POST /api/session` (standardised title), then `POST /api/session/<id>/prompt` with the filled text;
4. on success the instant is written to the state file;
5. one run per schedule at a time — a slow session never doubles the next one;
6. once the pass finishes, its line goes to `sessions.log` and the session is deleted.

Credentials come from the same `service.json` the Jarvis reads; nothing is hard-coded.

## Help

```bash
node crontab.mts help                       # the manual, with every job read from config.json now
node crontab.mts status                     # last run of each job + its last sessions.log line
node crontab.mts help --config <path>       # another config (env: CRONTAB_CONFIG)
```

Read-only: it parses the config with the plugin's own `parseConfig`, so it lists exactly the jobs the
timer sees. Needs a Node that strips types (23.6+, or 22.6+ with `--experimental-strip-types`).

## Test

```bash
node test/schedule.selftest.mts
node test/help.test.mts
node test/clock.test.mts       # 40 s: the service and OpenCode's timer, over a stand-in OpenCode
```

The rules are pure: interval, titles, idle, placeholders, finished-detection and the log line are
tested without a timer or a session.
