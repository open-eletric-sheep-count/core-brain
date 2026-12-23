# Installation: OpenCode V2, Codex and other CLIs

**The short way:** with Node.js 24+, run `npx @oesc/core-brain install` on Linux, macOS or Windows — it
asks for the clients and the main one, installs, starts the service and ends with `doctor`. See
[README.md](README.md#getting-started). This manual describes the older installers, which still work.

Run these commands from the repository root.
For guided installation, give an agent the prompt in [README.md](README.md#getting-started).

## 1. Choose the host

**Coming from an install older than 1.2? Read [UPDATE.md](UPDATE.md) first** — the JSON store became
`memory.db`, and the migration has to happen before the new code reads the data. The running version
is one line: `cat ~/.config/opencode/plugins/core-brain/VERSION`.

| Host        | Source            |
| ----------- | ----------------- |
| OpenCode V2 | `global/opencode` |
| Codex       | `global/codex`    |
| Claude Code | `global/claude`   |
| Other CLI   | Adapter required  |

## 2. Requirements and download

Install Git, Bash, Python **3.11+**, Node.js **24+** and npm. Install the chosen
CLI using its official instructions. The current OpenCode V2 website documents
`npm install -g @opencode/cli`;
Confirm the actual executable and version before continuing. The Codex adapter
was originally validated against CLI **0.163.0**; native checkpoint formats and
hook support must be checked when using another version.

### The embedding model (downloaded on first use)

The store's “meaning” search needs a local encoder — `embedModel` in the memory
config, `multilingual-minilm` by default. **The installer does not ship it**: the
first `core_memory` call that needs a vector fetches it from **Hugging Face** and
caches it under `<memory-home>/models/` (`~/.config/core-brain/models/` unless
`CORE_BRAIN_MODELS_DIR` says otherwise, or `--models-dir PATH` at install time).

- **Online machine, nothing to do:** the download happens by itself, once.
- **Offline or air-gapped:** fetch the model once on a machine that has network,
  copy `<org>/<name>/` (for example `Xenova/…`) into `<memory-home>/models/`, and
  run with `CORE_BRAIN_OFFLINE=1` — remote fetching is then refused, so a missing
  cache fails loudly instead of hanging.
- **Changing `embedModel` invalidates every stored vector:** the old ones are not
  comparable with the new ones, so a change is always followed by a full reindex
  of the store.

```bash
git clone https://github.com/open-eletric-sheep-count/core-brain.git
cd core-brain
bash install.sh --help
```

If a checkout already exists, inspect its branch and local changes and reuse it.
Do not discard changes to obtain a fresh copy.

## 3. For OpenCode V2

```bash
bash install.sh --host opencode --dry-run
bash install.sh --host opencode --install-runtime
```

The default destination is `~/.config/opencode`, the source is `global/opencode`. V2 discovers plugin packages
under `plugins/` and skills under `skills/`. Do not register the same package
again through an additional `plugins` configuration entry.

Agents come from `global/agents/`, the one copy every CLI shares, and are installed in
`~/.config/opencode/agents/` (how: [section 4.4](#44-global-helpers-and-role-prompts)). OpenCode V2 also recognizes the legacy `agent/`
directory for backward compatibility; keeping duplicate copies is unnecessary.
Helpers are copied to `helpers/`.
Select `ORACLE` in OpenCode, or merge `"default_agent": "ORACLE"` into the
existing configuration when that is the desired default. The ORACLE injection
lists apply to that agent; other agents need their own list or `ALL`.

The installer also merges memory policy into `~/.config/core-brain/config.json`.
The `ORACLE` identity opts into the original automatic memory hooks by default;
choose other identities with repeated `--agent NAME` options. Existing identity
permissions are retained. File injection follows the original per-agent
configuration in `plugins/context-inject/config.json`; relative paths resolve
from that plugin directory. Install only references that exist on the target.

Restart OpenCode V2, run `opencode plugin list` (or the verified V2 executable),
and open a new session. Verify the configured file injection, a controlled
memory store/recall, and reinjection after an actual compaction.

The backward-compatible global entry point accepts either host:

```bash
bash global/opencode/install-global.sh
bash global/opencode/install-global.sh --host codex
```

### 3.1 Required Administration MCP

The OpenCode plugin supplies the session-scoped `core_memory` tool. Its separate
administration server is also copied, but is not registered automatically. Ask for the user the permission to update global opencode.json the mcp config (create if not exist):

```json
{
  "mcp": {
    "servers": {
      "core-brain": {
        "type": "local",
        "command": ["/absolute/path/to/node", "/absolute/path/to/.config/opencode/plugins/core-brain/mcp/server.js"],
        "environment": {"CORE_BRAIN_HOME": "/absolute/path/to/.config/core-brain"}
      }
    }
  }
}
```

Use V2's `mcp.servers` and `environment` keys. Include custom runtime/model
environment values when applicable. Restart OpenCode and verify with
`opencode mcp list`. `core_recall` is a global administration view; agent-scoped
recall continues to use the plugin's `core_memory`. The Codex adapter registers
its own `core_memory` MCP and does not install this administration surface.

### 3.2 The scheduler (optional) — dreams while the machine rests

`core_memory` is a **first-class tool**: the agent calls it directly, like `read` or `bash`. Nothing
to install for it — the plugin registers it (`options: { codemode: false }`). It pays its schema in
every request instead of making the model write JavaScript.

The `crontab` plugin ships **disabled** (`"enabled": false`). To let a store dream on its own, three
things must be true:

1. the dream master switch is on — `"dreams": true` in `~/.config/core-brain/config.json`
   (see the README, "The dream switch"); otherwise every pass is refused at the first call;
2. the scheduler is on and has a schedule;
3. the machine actually rests — `minIdleHours` is measured from the USER's own sessions, in OpenCode and in
   Claude Code.

With the `core-brain-mcp` service installed ([section 4b](#4b-claude-code)) the clock runs there and ticks
with every CLI closed; without it, inside OpenCode. The dream itself runs in an OpenCode session either way,
with the model of its `agent` (or the app's default), so OpenCode and that model must be available.

```jsonc
// ~/.config/opencode/plugins/crontab/config.json
{
  "enabled": true,
  "tickSeconds": 30,
  "schedulerPrefixes": ["dream-", "session-", "crontab:"],
  "schedules": [
    {
      "id": "dream",
      "everyMinutes": 60,
      "enabled": true,
      "minIdleHours": 4,
      "onlyIf": "node ../core-brain/mcp/dream-ready.mts ORACLE",
      "agent": "ORACLE",
      "title": "dream-{timestamp}",
      "prompt": "Load the skill `dream` with the skill tool and follow it. The machine has been idle for {idleHours} hours. If that is below 4, do nothing and end. Do not touch anything else."
    }
  ]
}
```

- **`agent` is mandatory here.** A session created through the API carries no `agent` unless it is
  sent, and `core_memory` resolves the caller from the session record: without this field every call
  is refused with `could not resolve the running agent` (measured 2026-11-27: a pass ran eight minutes
  and wrote nothing).
- **`minIdleHours`** — a pass that would fire earlier creates **no session**; it records the attempt
  and is re-checked on the next tick.
- **`onlyIf`** — asked before the session is created: no session when dreams are off or today's are done.
- **`schedulerPrefixes`** — the titles that mark a session as the scheduler's own. They are excluded
  from the idle measurement (a dream session must not reset the clock it was triggered by).
- **A finished session is removed.** Every session the scheduler creates is deleted once it finishes
  (idle, nothing running after it, 30 min of grace); one line per pass is written first to
  `~/.local/state/opencode/crontab/sessions.log` — title, id, duration, outcome, error count, the
  error itself and whether the delete worked. That log is the only record left, so read it when a
  pass looks silent.
- **Nothing is a hard requirement:** with the scheduler off, the dream still runs on demand
  (`dream.sh now`).
- **What is configured now:** `node ~/.config/opencode/plugins/crontab/crontab.mts help` prints every
  job (type, interval, agent or command, enabled) read from that `config.json`; `… status` prints each
  job's last run and its last `sessions.log` line. Both are read-only.

### 3.3 What changed, told to the agents — `changelog`, OpenCode and Claude Code

`plugins/changelog` reads every JSON feed in `~/.config/opencode/changelogs.d/` and tells each session,
once, the entries it has not seen (as a message in the transcript), and the new name when a call still
uses a renamed one. Core-brain ships `changelogs.d/core-brain.changelog-feed.json`; other projects (Jarvis, your own)
ship theirs the same way, from their `global/opencode/changelogs.d/`. Nothing to configure; to check
the installed feeds:

```bash
node ~/.config/opencode/plugins/changelog/changelog.mts check
```

Feed format, options and the log: `global/opencode/plugins/changelog/README.md`.

## 4. Install Codex

### 4.1 File injection and complete suite

The complete Codex installation includes the A New Brain Storm methodology:
its adapted skill and scripts, helper, four persona prompts and ORACLE prompt.

The suite includes the native file injector. To add only that component to an
existing Codex installation, run `bash install.sh --host codex --context-inject-only`
(preview with `--dry-run`). This leaves MCP configuration, memory and skills
untouched. It loads the existing `${CODEX_HOME:-~/.codex}/roles/ORACLE.md` on
root startup and after compaction. The complete suite installs the project's
ORACLE and role library; injector-only mode keeps existing roles unchanged, so
provide that file separately when using it on a fresh profile.
Existing customized file lists are retained. See the
[context-inject Codex manual](global/codex/adapters/context-inject/README.md)
for event mappings, per-agent selection and native lifecycle limitations.

On Linux or macOS:

```bash
bash install.sh --host codex --dry-run
bash install.sh --host codex --install-runtime
```

The installer copies `global/codex/adapters/core-brain` into
`${CODEX_HOME:-~/.codex}/adapters/core-brain`, copies the three memory skills
and Brain Storm workflow into `~/.agents/skills`, merges only the `core-brain` MCP section in
`config.toml`, and merges memory and context-injection handlers in `hooks.json`
(`SessionStart`, `UserPromptSubmit` and `SubagentStart`).
Other MCPs, hooks, settings and memory identities are preserved. Existing
`codex` permissions are retained and its `inject` flag is enabled. All Codex
roles use this fixed identity; there is no per-role private isolation.

The full suite also maps `global/codex/rules/*.md` to `CODEX_HOME/roles/` and
copies `global/codex/helpers/` to `CODEX_HOME/helpers/`. Your project-edited
ORACLE is the installation source. Changed existing installed files receive
the normal backups.

`runtime-config.json` in the installed adapter contains the selected memory,
runtime and model paths. `launch.mjs` supplies these same values to both the MCP
and hooks, then starts the unchanged original adapter entry point. Installation
does not rely on an MCP environment table configuring independent hook processes.

On native Windows, the Python entry point works without Bash for the file and
configuration installation:

```powershell
python scripts/install_global.py --host codex --dry-run
python scripts/install_global.py --host codex
```

Resolve a real Python 3.11+ executable if `python` is a Windows Store alias. Use
a matching native Windows Node/runtime/model installation. Provisioning with
`--install-runtime` requires Bash and npm; the Windows-with-WSL arrangement below
is also supported and is the arrangement exercised on the source machine.

### 4.2 Windows Codex with a WSL runtime

Run the installer **inside the selected WSL distribution as the selected user**.
Point it to the Windows Codex configuration and Windows user skills directories.
For example, customize every user and profile path in this example:

```bash
cd /mnt/s/core-brain
bash install.sh --host codex \
  --target /mnt/c/Users/YOUR_WINDOWS_USER/.codex \
  --skills-dir /mnt/c/Users/YOUR_WINDOWS_USER/.agents/skills \
  --memory-home /home/YOUR_LINUX_USER/.config/core-brain \
  --wsl-distro Ubuntu --wsl-user YOUR_LINUX_USER \
  --install-runtime
```

Add `--dry-run` to preview first. The installer registers `wsl.exe` with separate
arguments, the detected Linux Node executable, explicit Linux environment values
and the installed adapter path as visible from WSL. The adapter may execute from
the Windows-mounted directory; a second WSL copy is not required. MCP and hooks
share the chosen existing Linux memory home. Another WSL distro, Linux user or
Windows profile requires adjusted paths and access.

Checkout locations vary by machine; `S:\core-brain` is only a source-machine
example, not an installer default. A WSL Codex client itself uses the normal
Linux installation without `--wsl-distro`.

### 4.3 Activate and verify

Restart Codex, open `/mcp` and confirm `core-brain` exposes `core_memory`. Open
`/hooks`, review the installed commands and trust the installed handlers through the
native Codex flow. The installer does not alter trust records or bypass review.
Already disabled Codex hooks are reported before configuration is written.

Use a fresh session to store and recall an isolated test memory. Then verify
automatic prompt learning and an actual `/compact` continuation, including
restart/resume. Remove test records afterwards. File installation alone is not
proof that the model, hooks or the running session's tool catalog are working.

### 4.4 Global helpers and role prompts

| Resource           | Repository source          | Global destination                 |
| ------------------ | -------------------------- | ---------------------------------- |
| OpenCode agents    | `global/agents/`           | `~/.config/opencode/agents/`       |
| OpenCode helpers   | `global/helpers/`          | `~/.config/opencode/helpers/`      |
| Claude Code agents | `global/agents/`           | `~/.claude/agents/`                |
| Claude Code helpers | `global/helpers/`         | `~/.claude/helpers/`               |
| Codex role prompts | `global/codex/rules/`      | `${CODEX_HOME:-~/.codex}/roles/`   |
| Codex helpers      | `global/codex/helpers/`    | `${CODEX_HOME:-~/.codex}/helpers/` |

**One copy, one sheet per CLI.** `global/agents/` and `global/helpers/` are neutral: where a CLI has its
own name for something, the text carries a mark (`{{home}}`, `{{tool:question}}`), and lines for some CLIs
only sit between `<!-- only: claude -->` and `<!-- end -->`. `global/hosts/<cli>.json` is the sheet that
answers the marks, and `scripts/host_files.py` writes each CLI's files. A mark without an answer stops the
installation. Edit the neutral copy, never an installed file. A layer installed on top (taulukko) can glue its
own rules after one of them, with the same marks resolved:
`python3 scripts/host_files.py --host claude --show agents/ORACLE.md --append ADDENDUM.md`. Codex still has its own copy
(`global/codex/rules`, `global/codex/helpers`) and does not use the sheets yet.

The complete `bash install.sh --host opencode` and `--host codex` commands
install the corresponding helpers automatically. To copy only the helper files
without changing MCPs, memory or hooks, review existing files, then use:

```bash
# OpenCode
python3 scripts/host_files.py --host opencode   # agents and helpers; --dry-run only counts

# Codex: the same directory must be the home used by the Codex process
codex_target="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$codex_target/helpers"
cp -R global/codex/helpers/. "$codex_target/helpers/"
```

These manual copy commands replace same-named helper files. Use the full
installer when its automatic backups are desired. In Windows-with-WSL, use the
Windows profile's `/mnt/c/.../.codex/helpers` destination when the Codex client
runs on Windows; plain `$HOME/.codex` inside WSL belongs to the Linux profile.

Helpers are Markdown procedures read on demand. Role Markdown files are prompt
references; copying them does not register native Codex agent types or executable
`.rules` policies. The ORACLE explains native tool mappings and passes the role
prompt plus the Codex runtime contract in an authorized child brief. Other role
and helper bodies retain their original reference text.

Workflow labels are not skill IDs. Tico and Teco uses its helper plus `be-judge`
and `bot-forum`; when all are installed, ORACLE presents it first as option 1
and recommended. Other workflows also require their actual installed skills.
The full Codex suite includes three memory skills and the adapted A New Brain
Storm workflow; other workflow skills may need separate installation. Secretary
roles need a separately available mail/calendar backend; copying a role does
not enable or restore excluded MCPs.

### 4.5 Injector configurations and path resolution

Paths in the two injectors resolve from the **installed plugin/adapter directory**,
not the current workspace and not the folder containing an external config file.
The memory home and the helper directory do not change that base.

| Runtime                              | Configuration to inspect                                                 | Relative path example and result                                            |
| ------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| OpenCode                             | `<OpenCode global>/plugins/context-inject/config.json`                   | `CORE_BRAIN_HOWTO.md` refers to the sibling guide copied with the plugin    |
| Native Codex on Linux/macOS          | `<CODEX_HOME>/adapters/context-inject/config.json`                       | `../../roles/ORACLE.md` refers to `<CODEX_HOME>/roles/ORACLE.md`            |
| Native Codex on Windows              | Same adapter path in the Windows profile                                 | The same relative entry resolves to the Windows profile's `roles/ORACLE.md` |
| Windows Codex executing hooks in WSL | Config in the Windows-installed adapter, read through `/mnt/<drive>/...` | The same relative entry reaches the Windows-installed role file through WSL |

`global/codex/rules` is a **source** directory; `roles` is the **installed**
directory. Keep the runtime entry `../../roles/ORACLE.md` with this installer.
Repository adapter configs are deployment templates; their default relative
entries are meant for the installed layout, not direct execution from checkout.
The full suite now supplies the role file, so a fresh home can inject it.

To select other Codex files, edit the installed adapter's `config.json`, under
`injections.agents.codex` or `ALL`, with `session.created` and
`session.compacted` arrays. Injector-only and full Codex updates preserve that
installed configuration. Changing the repository template changes fresh installs;
merge desired template changes explicitly into already customized profiles.

Use absolute paths for the **operating system running Node**: `C:/...` for native
Windows and `/mnt/c/...` or `/home/...` when the hook executes in WSL. The original
injector does not translate Windows absolute file entries for Linux. Relative
entries avoid this platform distinction. Do not use literal `$HOME` in JSON
entries. If using the adapter's optional external-config argument, provide an
absolute config path; its file entries still resolve from the adapter directory.

For OpenCode, change the source plugin configuration and reinstall, or select an
external configuration through the plugin's supported `configPath` option. The
public default's three HOWTO paths all refer to installed sibling files. A
personal configuration overlay may replace that config with machine-specific absolute
paths; check those after overlay installation. If the overlay also installs
`PERSONAL_RULES.md` in the OpenCode global root, `../../PERSONAL_RULES.md` is a
portable entry. The public suite does not supply personal rules.

For a nondefault Codex target, launch Codex with the matching `CODEX_HOME`:

```bash
CODEX_HOME=/absolute/path/to/custom-codex codex
```

```powershell
$env:CODEX_HOME = 'D:\custom-codex'
codex
```

An OpenCode `--target` override only copies files; it does not configure the
running CLI's global location. Prefer the documented default. If placing plugins
elsewhere, register their absolute package paths through the actual OpenCode
configuration and arrange agent/helper discovery explicitly; copying to another
directory alone does not make OpenCode load it.

After any installation, inspect `/hooks` in Codex and restart as required. Verify
startup and compaction with the selected ORACLE file, plus the current skill/MCP
catalog. Helpers are loaded only when needed; they are not all injected on startup.

## 4b. Claude Code

```bash
bash global/claude/install-global.sh
```

It can be repeated: only what changed is written, and other agents, MCP servers and hooks stay as they are.

| What | Where |
| ---- | ----- |
| Agents and helpers | `~/.claude/agents/`, `~/.claude/helpers/` |
| `core-brain-mcp`, a user service (systemd) | `http://127.0.0.1:7130/mcp`; port: `CORE_BRAIN_MCP_PORT` |
| MCP server `core-brain`, user scope | `~/.claude.json` |
| Hook after each tool (`PostToolUse`, type `http`) | `~/.claude/settings.json` |
| Injection hook (`SessionStart`, `SubagentStart`) and its list | `~/.claude/hooks/core-brain/`, `~/.claude/context-inject.json` |

- **Agents.** `claude --agent ORACLE` starts a session as the ORACLE; ordinary sessions do not change. The
  other roles are subagents any session can call. The `_EXTENDED` twins are not installed, because Claude
  Code chooses the model per call, nor are the `CB_*` agents, which test the OpenCode memory plugin.
- **Skills.** `skills_search` and `skills_load` read the same index as OpenCode's `skill-gateway`.
- **Reminder and diary.** The hook records used skills and reminds a session that has gone half an hour
  without any (`plugins/skill-usage`).
- **Clock.** The service also keeps the clock of the `crontab` plugin ([section 3.2](#32-the-scheduler-optional--dreams-while-the-machine-rests)).
- **File injection.** `~/.claude/context-inject.json` lists the files put in front of each agent, in the same
  format as the OpenCode plugin ([section 4.5](#45-injector-configurations-and-path-resolution)): `ALL` for
  everyone, `MAIN` for the session the USER talks to (Claude Code gives it no agent name; this is how it gets
  what OpenCode gives its default agent), or an agent's name — a subagent without a name gets `ALL` only;
  `session.created` (a new session, `/clear`, a subagent) and
  `session.compacted`. Paths are absolute, start with `~/`, or are relative to `~/.claude`. It is installed
  empty and never overwritten; a change counts from the next session. Claude Code cuts long hook texts, so
  above 9,500 characters in total the agent gets the list of files to read instead.
- **Memory.** The service holds the memory engine, loaded once for every CLI, and serves `core_memory` as one
  more tool. Five hooks of type `http` (to `/hook/claude/memory`) give Claude Code what the OpenCode plugin
  gives OpenCode — the plugin itself runs behind them: the memory block at the start of a session or a
  subagent and again after a compaction, learning from the prompts and from what a compaction discards, and
  the caller written into `core_memory`'s input (PreToolUse), so the model cannot use another agent's memory.
  Who calls: the session the USER talks to is `ORACLE` (`CORE_BRAIN_CLAUDE_MAIN_AGENT` changes it); a
  subagent with an agent file in `~/.claude/agents` is that agent; any other subagent (general-purpose,
  Explore, …) stores in `global`. Service down: the hooks answer nothing and the session goes on.
- **Not there yet:** dreams (they still run in OpenCode).

Open a new session to see them: `/agents` lists the agents and `/mcp` the server.

## 5. Options, runtime, updates and rollback

| Option                   | Meaning                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `--host opencode\|codex` | Select installation; default `opencode` for existing callers                            |
| `-d, --target PATH`      | Host configuration directory                                                            |
| `-s, --source PATH`      | Override that host's source tree; retains the legacy overlay interface                  |
| `--memory-home PATH`     | Live memory policy and records; defaults to `CORE_BRAIN_HOME` or `~/.config/core-brain` |
| `--skills-dir PATH`      | Codex user skill directory; default `~/.agents/skills`                                  |
| `--agent NAME`           | OpenCode automatic-memory identity; repeatable; default `ORACLE`                        |
| `--node PATH`            | Node executable for Codex; default resolved from `PATH`                                 |
| `--runtime-dir PATH`     | Runtime location; environment override or `<memory-home>/runtime`                       |
| `--models-dir PATH`      | Model cache location; environment override or `<memory-home>/models`                    |
| `--install-runtime`      | Run the original pinned npm runtime provisioning script                                 |
| `--dry-run`              | Validate and report the plan without installing files or runtime packages               |

Without `--install-runtime`, an existing real runtime is required for embedding
operations. The runtime is `@huggingface/transformers@4.3.0`; the model is
`Xenova/bge-small-en-v1.5`. The first real embedding operation downloads model
weights; use `CORE_BRAIN_OFFLINE=1` only after caching them. There is no automatic
production fallback to a test embedder. Runtime packages, model weights and live
memory remain outside this Git checkout.

For OpenCode with custom memory/runtime/model paths, launch OpenCode with the
matching `CORE_BRAIN_HOME`, `CORE_BRAIN_RUNTIME_DIR` and `CORE_BRAIN_MODELS_DIR`
environment variables. The file installer does not change your shell profile or
the environment of an already running OpenCode process.

Re-run the same command to update. Identical files are left untouched. Every
changed existing file receives **no** copy: the installer keeps no backups at all — the repository is the archive, and a replaced file is one `git show` away;
configuration is validated before writing. File-write errors restore the
previous written files; a separately requested npm runtime installation is not
part of that file transaction. Backups may contain your existing configuration;
keep them private. The installer preserves live records and does not uninstall
unrelated components or delete obsolete files automatically.

To roll back, close the host, restore the relevant backup files and remove only
new files belonging to this installation. Preserve the chosen memory home and
other user settings. Re-review changed native hooks when required by Codex.

## 6. Adapting another CLI

Use the README agent prompt and verify the target's current official contracts.
The required adaptation points are:

1. MCP stdio registration and tool naming. `codex-mcp.mjs` fixes identity to
   `codex`; a different identity needs an explicit host adapter and policy.
2. Startup/context and user-prompt lifecycle events, with that CLI's supported
   trusted hook mechanism. Map them to the original plugin callbacks.
3. Compaction: provide the actual discarded and retained textual message parts
   for the named session, then deliver recalled context through a supported
   instruction channel. Native summaries stay owned by the host.
4. Skill discovery, resource paths and always-loaded instructions. OpenCode's
   `context-inject` plugin is not a portable Codex or third-party plugin.
5. Shared memory/runtime/model paths, permissions, restart/resume behavior and
   concrete integration tests. Unsupported hooks or transcript formats must be
   reported as limitations rather than claimed to work.

Keep the original learning and retrieval logic unchanged: whole textual parts,
original cues, trimming, metadata, opt-in, recall-before-learning and duplicate
check. The Codex adapter delivers developer context instead of OpenCode's full
system array. Legacy checkpoints without `replacement_history` and histories
containing rollback still require host reconstruction. The separate Codex
`context-inject` adapter supplies configured file injection through native
startup/compaction hooks, with the limits documented in its
[README](global/codex/adapters/context-inject/README.md). OpenCode per-role
memory identity is not supplied by the Codex adaptation.

For the agents and helpers, a new CLI needs a sheet in `global/hosts/` and, if its agent files have another
header, a branch in `header()` of `scripts/host_files.py`. A CLI that speaks MCP over HTTP gets the skills
from the `core-brain-mcp` server with nothing but its address.

## 7. Verification and references

| Symptom                                       | Action                                                                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ENGINE_UNAVAILABLE`                          | Provision the real runtime and verify the selected runtime/model paths                                                                             |
| `STALE_INDEX`                                 | Use the original administration `reindex` action for the named namespace; see the [plugin reference](global/opencode/plugins/core-brain/README.md) |
| Invalid public identity without global access | Correct the policy: `private:false` and `hasGlobalAccess:false` is an invalid combination                                                          |
| No automatic memory context                   | Check the identity's `inject` setting, actual host tool catalog and native hook review/state                                                       |
| Wrong data location                           | Compare the plugin/MCP/hook memory home and all runtime environment values                                                                         |
| File context missing                          | Check installed injector config, resolved file paths, selected agent and native hook review; see section 4.5                                       |

```bash
python3 tests/test_install.py
node tests/codex-compaction.mjs
node --test tests/codex-context-inject.mjs
bash global/opencode/plugins/context-inject/check.sh
bash global/opencode/plugins/core-brain/check.sh
```

Set `OESC_TEST_RUNTIME` and `OESC_TEST_MODELS` to cached real directories to
include the installer suite's real-model hook integration. Otherwise that case
is explicitly skipped. Existing source suites distinguish fixtures, real-model
checks and their original unsupported cases.

- [OpenCode V2 installation](https://opencode.ai/v2/docs/)
- [OpenCode V2 plugins](https://opencode.ai/v2/docs/plugins/)
- [OpenCode V2 agent directories](https://opencode.ai/v2/docs/agents/)
- [OpenCode V2 configuration](https://opencode.ai/v2/docs/config/)
- [OpenCode V2 skills](https://opencode.ai/v2/docs/skills/)
- [OpenCode V2 MCP registration](https://opencode.ai/v2/docs/mcp-servers/)
- [Codex customization and MCP](https://learn.chatgpt.com/docs/customization/overview)
- [Codex skills](https://learn.chatgpt.com/docs/build-skills)
- [Codex native hooks and trust](https://learn.chatgpt.com/docs/hooks)
- [Codex executable rules](https://learn.chatgpt.com/docs/agent-configuration/rules)
