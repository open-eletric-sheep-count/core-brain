# opencode-agent-model-guard

> **Supported host: OpenCode only (V2).** It relies on OpenCode's plugin hooks (`permission.evaluate`,
> `tool.execute.*`) and on the local OpenCode service API. There is no Codex or other-CLI version, and it
> lives only under `global/opencode/`.

Limits subagent launches **per engine** (the provider a session runs on). With no `engines` entry for an
engine, the plugin does nothing — the public default has no limits.

## The rule

For a launch whose child will run on engine **E**, with an entry `engines.E = { maxDepth, maxChildren }`:

- **depth** — refused when the launching session is already `maxDepth` levels deep (`parentID` chain;
  a top-level session is level 0, so `maxDepth: 1` means a subagent may not launch another);
- **children** — refused when the launching session already has `maxChildren` children **alive on E**.
  A child is alive while `time.busy > time.idle`, or while it has no `time.idle`.

Launches from other sessions are not counted: each session is bounded by its own children.

## Which engine

The engine the **child** will run on, because that is the engine the launch loads:

1. the target agent's declared model (`agents.<NAME>.model` in the config file);
2. when it declares none (the `*_EXTENDED` agents inherit), the launching session's **current** model.

Measured 2026-12-13 over the 314 child sessions in the service: 112 ran on a provider other than their
parent's (41 deepseek → SGLang, 25 opencode-go → SGLang), so keying the limit by the launching session
let a cloud parent flood the local engine. The declared model predicted the child's provider in 201 of 201
cases; the inherited ones match the parent's model at launch time.

## Where the counts come from

The OpenCode service, the way the `crontab` plugin already calls it: URL and password from
`~/.local/state/opencode/service.json` (override: `OPENCODE_SERVICE_FILE`), Basic auth, **127.0.0.1 only**:

- `GET /api/session/<id>` — `parentID` (depth) and `model.providerID` (inherited engine);
- `GET /api/session?parentID=<id>&limit=500` — the children and their `time.busy`/`time.idle`.

A child appears in the service ~4 ms after the permission check (measured 00:27:14.316 → .320), so an
allowed launch leaves a **reservation** that counts against the limit until its child is listed
(or 30 s pass). Checks of one session run one at a time.

**Fail-open.** Service unreachable → children are not counted, the launch passes, and the log says
`service unreachable — children not counted, launch allowed`.

Four earlier designs counted from memory and failed (2026-12-12/13): the engine read from the agents
file, calls «in flight» (a background dispatch returns in ~20 ms), launches in a 10-minute window
(blocked after the children had finished), and child ids parsed from the dispatch result (it is the
agent's text, not the id).

## Refusals

```
[agent-model-guard] LAUNCH REFUSED — opencode-go allows 2 child session(s) alive per session, and THIS
session already has 2 on opencode-go. AWAIT one of them before launching the next. …
[agent-model-guard] LAUNCH REFUSED — depth limit. On opencode-go a chain may go 1 level(s) deep, …
```

Log: `~/.local/state/opencode/agent-model-guard.log` (`launch reserved … engine= depth= running=`,
`DENIED depth|children …`). Ledger: `~/.local/state/opencode/launches.jsonl`, same line format as before;
in `launch_evaluated`, `local` now means «the child's engine has limits», and a refusal adds a
`{"kind":"refused","engine":…,"reason":"depth|children"}` line. `launch-ledger.sh` then shows the call's
`returned status=error` as «refused by the guard: NO child was created», not «the CALL died».

## Configuration — `agentModelGuard` in core-brain's global config

The limits live in a dedicated section of `~/.config/core-brain/config.json` (or
`$CORE_BRAIN_HOME/config.json`), next to the memory policy:

```jsonc
{
  "agents": [ … ],
  "agentModelGuard": {
    "enabled": true,
    "engines": {
      "SGLang": { "maxDepth": 1, "maxChildren": 1 },
      "opencode-go": { "maxDepth": 1, "maxChildren": 2 }
    }
  }
}
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` turns the guard off. |
| `engines` | `{}` | Provider id → `{ maxDepth, maxChildren }`. Exact name, case ignored (`opencode` never matches `opencode-go`). Either limit may be left out. `maxConcurrent` is still read as `maxChildren`. No entry = no limit. |
| `launchActions` / `launchTools` | `["task","subagent"]` | The permission action and tool ids that are launches. |
| `maxLaunchMinutes` | `30` | A launch record that never returns is swept from memory after this. |
| `configPaths` | `~/.config/opencode/opencode.json(c)` | Where the agents' declared models are read. |

The installer (`bash install.sh --host opencode`) adds the section with **no limits**
(`{"enabled": true, "engines": {}}`) only when it is missing; an existing section is never overwritten.
The plugin is auto-discovered under `plugins/` — do **not** register it again in `opencode.json`.
Plugin options given there (if any) still override the section key by key.
Removed options: `localProviders`, `blockParallel`, `blockNested`, `parallelScope`, `engineDefault`.

## Help

```
node guard.mts help          # the manual: config file used, enabled, each engine's limits, log and ledger
bash launch-ledger.sh help   # the ledger reader's manual
```

Read-only. `guard.mts` resolves the section with the same functions the plugin uses
(`configFileFor`, `sectionOf`, `resolveOptions` in `launch-rules.ts`), so the limits it prints are the
limits enforced; an engine not listed prints as «no limit». Plugin options in `opencode.json` (if any)
are not read by the help.

## Test

```
node --experimental-strip-types test/agent-model-guard.selftest.mjs
node test/help.test.mts
```

The pure rule (`launch-rules.ts`) and the plugin end to end against a fake service on 127.0.0.1, with HOME
in a temp dir so the real log and ledger are untouched.

## Double-load safety

OpenCode V2 creates several instances of a plugin (one per location; measured: 8 per reload). They all
share one process-global state and every record is keyed by tool-call id, so a launch is never counted
twice — the same holds if the plugin is also listed in `opencode.json`, which is not needed.

## Known limits

- The service's `parentID` filter and the `time.busy`/`time.idle` pair are host behaviour, measured on
  OpenCode 2.5.1, not a documented contract.
- The real-host end-to-end (a running OpenCode with this version installed) is the USER's install step;
  the selftest uses a fake service and a read-only probe against the real one.

- It guards **launches**, not the engine: it cannot abort a request, and it does not replace the fix for
  the client-timeout/ghost livelock (provider timeout/retry — see
  `orchestrator/docs/tmp/diagnostico-gpu-sessao-fantasma.md`).
- A denied launch is refused **before** the subagent session is created, so the caller sees a clean
  denial message instead of a broken child.
