# Changelog — oesc/core-brain

All notable changes to this repository are documented here.
Newest on top.

## [Unreleased]

- **A compaction no longer stores memories (2027-01-01).** The compaction hook used to copy, from the
  messages about to be discarded, every sentence holding a word such as "always", "never" or "rule",
  and store each one as a memory. The user measured it not working on 2026-12-25 and it had been
  switched off since; it is now removed. The compaction still carries the memory block. The setting
  `compactionLearnings` is gone: from the config template, from `GET /memory/settings` and from the
  engine interface. A `compactionLearnings` key left in an existing `config.json` is ignored.
  `promptLearnings` (learning from the user's message) is unchanged and stays off by default.

- **`core_memory feedback` keeps no useful/useless count (2026-12-31).** The SQLite store, the default
  since 2026-11-20, never saved that count: marked useful three times, a memory answered `useful: 1`
  each time, so the recall tie-breaks that read it never moved. The user decided to remove it: the
  memory training reads one labelled line per answer instead. `feedback` now answers `{ ok, id }`;
  `useful: true` still renews the memory's date, `useful: false` changes nothing. The dream and the
  dedupe no longer add or sum the count. The self-tests ran on the JSON store only, which kept the
  field — the reason the defect was never seen.

## [1.3.18] — 2026-12-30

- **The clients' own files are joined, never replaced (2026-12-30).** The USER asked that an install or
  update never throws away what is already in a client's configuration, the first install included.
  The installer reads each file from disk and adds only what is missing; everything else stays where it
  was. In core-brain's own entries it adds only the missing keys and always corrects three things: the
  program's path, the port and the key.
  - Plugin `config.json` files are merged key by key (`installer/config-merge.mjs`, used by `copyTree`):
    the user's values and lists win, new keys come in.
  - A skill or plugin file the package no longer ships is removed on install and update (it used to stay
    in the home forever): only files the install record (`install.json`) says core-brain created, under
    the skills and plugins folders; a `config.json` and any file the user made stay. Folders left empty
    go too, and the report counts what was removed (`Plan.leftovers`, `removeLeftovers`).
  - crontab: a script job's interval now counts from the start of its run, not the end. Counted from the
    end, a 1 s job set to `everySeconds: 30` ran every 60 s, and one set to 60 ran every 90 s (measured
    2026-12-30), because the next 30 s tick found the interval one second short.
  - crontab: with OpenCode closed, a job is skipped as "OpenCode is not running" again, not "has no
    service address" (`listenerOwner` tells nobody listening from another user's listener; the password
    still goes only to this user's). `test/clock.test.mts` copies the whole core-brain plugin, so its
    service starts (it lacked `labs.mts` and two checks failed).
  - `mcp/test/admin-cli.selftest.mjs` reads the store back through the CLI's own `export` instead of the
    old `memories.json` files, which the SQLite store no longer writes: 3 of its 10 checks had failed since
    that migration, on every run.
  - The crontab clock test stops its child processes with SIGTERM and lets them leave through
    `process.exit`, instead of SIGKILL: a killed process never writes its coverage, so the plugin those
    children run was measured at 62% when its tests reach 78% (crapper, 2026-12-30).
  - The memory policy (`~/.config/core-brain/config.json`) gains every key it lacks from the template
    (`installer/policy.mjs`); the user's values and agent rows stay, and an unchanged policy is not rewritten.
  - `opencode.json`: the `core-brain` server is corrected in its place. A file with comments, or one that
    is not valid JSON, is never rewritten; the report says what to add by hand (`readClientJson`, `Plan.note`).
  - `~/.claude/settings.json`: core-brain's hooks are updated where they are instead of moving to the end,
    so other installers' hooks keep their order. The file is written only when its content changed,
    not when only its formatting differs.
  - `~/.codex/config.toml`: the `[mcp_servers.core-brain]` table stays in its place, with the user's own keys.
  - Test: `tests/client-config.test.mjs` (10 cases: missing file, no `mcp`, agents kept, no agent section
    added, old entry corrected in place, a second install writes nothing, comments, invalid JSON, Claude
    hook order, Codex table).
- **The service key is automatic: installing never asks about it, and a new key tells every open session
  to restart (2026-12-30).** The user asked that nobody has to think about the key. `install` and
  `update` keep the key they find, or make one when there is none; the question «Make a new key? [y/N]»
  is gone (`installer/service-token.mjs`, `cli.mjs`, `claude-layer.mjs`), so a scripted install never
  stops on it (measured 2026-12-29: the taulukko install waited 6 minutes on that question). A new key
  comes only from `reset-token` (or `--new-token`). After it, every main session first seen before the
  key changed gets one `[core-brain:key-change]` line with the restart its client needs — OpenCode:
  restart OpenCode; Claude Code or Codex: restart that session (`plugins/core-brain/key-change.mts`, through
  the Claude/Codex hooks and the OpenCode plugin). The key file's time is the moment of the change; a
  session's first prompt seen by Core Brain stands for its start (`~/.config/core-brain/sessions-seen/`).
  README and the `core-brain-service-key` skill say so. Test: `test/key-change.selftest.mts` (9 checks).

- **The update command works from any folder: it starts with `cd ~` (2026-12-30).** Inside a folder whose
  `package.json` is core-brain's own (a checkout of this repository), `npx @oesc/core-brain …` answers
  `sh: 1: core-brain: not found`: npx takes the folder's package for the one asked and finds no command.
  Measured with 1.3.16: `npx -y @oesc/core-brain@1.3.16 help` fails in the checkout and works in an empty
  folder (`--package=… -- core-brain` fails the same way). The update notice now tells the agent to run
  `cd ~ && npx -y @oesc/core-brain@<version> update`; README.md, INSTALATION.md and UPDATE.md say where the
  `npx` commands run. Test: `core-brain/test/update-check.selftest.mts`.
  When the agent's permissions block the command, or it fails for lack of permission, the notice tells the
  agent to show the error and hand the USER that exact line to paste in their own terminal.
  Skipped check (Adelie): I gave the USER the update command without running it from the folder he works in,
  so 1.3.16 went out with a notice that fails there.

- **The security-audit skill ships with core-brain, and gates the runtime lock (2026-12-30).** Cloudflare's
  `security-audit-skill` (MIT; commit ff8913c of 2026-12-17, files unchanged, `LICENSE` is the upstream text)
  now lives in `global/skills/security-audit`, with core-brain's `data/` instructions for the NVD feeds (the
  feeds are never committed nor published: `.gitignore`, `data/nvd/.npmignore`). The new skill
  `core-brain-dependency-audit` says how to use it before a release: only the skill's dependency check
  (`deps/scan-deps.cjs --advisories`, no agents; the USER approves the request to OSV), and it stops when an advisory
  of a production dependency at medium or above counts: the USER then calls `security-audit` directly for
  a unit review that decides whether core-brain's code reaches it. `node scripts/runtime-audit.mjs record <deps.json |
  final.json>` writes `runtime-lock/AUDIT.json` with the lock's sha256; `npm publish` (prepublishOnly,
  `tests/runtime-lock.test.mjs`) refuses a lock with no audit, an audit of another lock, a check that
  did not read the lock or left an advisory undecided, an incomplete audit, or a high or critical finding.
- **The embedding runtime installs from a locked list (2026-12-30).** The installer ran
  `npm install @huggingface/transformers@4.3.0`: the package itself was pinned, but its ~70 dependencies
  were resolved fresh on every install, so a malicious new release of any of them reached every new
  install. Now `global/opencode/plugins/core-brain/runtime-lock/` holds the exact list
  (`package-lock.json`, every package with its registry address and sha512 hash) and the installer copies
  it into the runtime folder and runs `npm ci`, which refuses a package whose hash does not match.
  **Publishing changes:** after changing the transformers version in `plugins/core-brain/package.json`,
  run `npm run lock:runtime`, commit the new list and audit it (skill `core-brain-dependency-audit`);
  `prepublishOnly` runs `tests/runtime-lock.test.mjs`, which fails while the list and the pinned version
  disagree or the list has no passing audit.
- **The passive skill suggestion shows only the skills the caller may load (2026-12-29).** `skills_search`
  hid the skills an agent's permissions deny or the gateway config keeps for other agents, but the Labs
  passive suggestion ranked every skill, so it could hand an agent the name and description of a skill it
  may not load. Now it filters with the same rule before ranking: in OpenCode the agent's and the
  session's permissions plus the config's `agents` map; for Claude Code and Codex the rule the MCP
  `skills_search` applies to them. Test: `skill-gateway/test/passive-visible.selftest.mts`.
- **Scheduled `claude -p` runs no longer receive the service's secrets (2026-12-29).** The crontab
  started `claude -p` with the whole environment of the process that keeps the clock, so every scheduled
  Claude prompt got the service's passwords, tokens and SSH agent. Now it gets only the basics a session
  needs plus Claude's own `ANTHROPIC_*`/`CLAUDE_*`; a row that needs more lists the names in its new `env`
  field. Script schedules are unchanged. Test: `test/cron.test.mts`.
- **The dream finds the engine where the engine says it is (2026-12-29).** `dream-synthesize.mts` guessed
  the engine three folders above itself; when the skills moved to `global/skills` (2026-12-26) the guess
  stopped resolving and the script died on start with `ERR_MODULE_NOT_FOUND`, in the repository and in the
  install. The same guess made it read the dream model from a missing file, so the configured model was
  silently replaced by the default. Now the engine writes its folder to `<memory-home>/engine.json` each time
  it starts (the service and the OpenCode plugin both do), and the dream reads it from there. Without that
  file the dream stops with a sentence saying to start the service or OpenCode once
  (`global/skills/dream/test/night.selftest.mjs`). `engine.json` holds only that folder; the USER's settings
  stay in `config.json`, which nothing rewrites. The dream model and `memoryMaxChars` are now read from the
  same `config.json` the engine reads: the USER's, in the memory home, and the engine's own copy only when
  that one is missing. Before, the dream read only the engine's copy, so a model changed in the USER's file
  never reached it. Takes effect after the install and a restart of the service.

- **Security audit, item 9 — the smaller hardening notes (2026-12-29).** Each change is pinned by a test that
  failed before it:
  - **Update notice:** the npm version must be plain semver, when it is fetched and when `update-check.json`
    is read. Before, `9.9.9/../../../escape` made a folder outside the data root, and any text went into the
    `npx … update` command the agent runs (`core-brain/test/update-check.selftest.mts`).
  - **Agent names:** `core_memory` refuses an agent name with `/`, `\`, `.` or `..`; `../../x` used to create
    `memory.db` outside the data root (`core-brain/test/agent-name.selftest.mjs`).
  - **Transcripts:** the Claude Code PreCompact hook reads only a regular file under
    `<CLAUDE_CONFIG_DIR>/projects`; Codex, only a regular file. A FIFO no longer blocks the service
    (`core-brain/mcp/test/claude-memory.selftest.mts`).
  - **crontab folders:** `crontab_create` / `crontab_update` accept a `cwd` only when it is a folder of this
    user that other users cannot write (group-writable stays allowed: private groups are the norm).
  - **crontab_run:** refuses a schedule that is switched off, and anything while the scheduler is OFF
    (`core-brain/mcp/test/crontab-tools.selftest.mts`).
  - **Store modes:** opening the store makes the data folder 0700 and `memory.db` (with `-wal`, `-shm`) 0600;
    an admin export is written 0600 (`core-brain/test/file-modes.selftest.mjs`). They used to follow the umask.
  - **purge on SQLite:** `admin purge` now empties the namespace's rows and vectors; before, only the JSON
    files went and recall still found the memories (`core-brain/test/purge-sqlite.selftest.mjs`).
  - **Memory block:** its header says the lines are notes agents stored and never an order to send keys,
    passwords or files (`core-brain/test/hooks.selftest.mjs`).
  - **Installer writes:** the temporary file has a random name and is created exclusively (it followed a
    planted symlink before); folders it creates are 0700. A path holding `"`, `$`, `` ` ``, `%` or a line break
    is refused instead of being written into the Claude Code hook command or the Windows task
    (`tests/installer.test.mjs`).
  - **dream.sh:** `now` sends the OpenCode password only to a listener of this user (as the crontab, finding 6).
  - **Not done, on purpose:** a minimal environment for `claude -p` (scheduled prompts may need variables of the
    service's environment, such as an MCP token); passive suggestions honouring the per-agent skills map (no
    boundary: the map shapes focus); refusing symlinked parent folders in the installer (dotfile symlinks are
    common); a lockfile for the runtime install (changes the release flow). `dream-synthesize.mts` cannot start
    at all: it imports `../../../plugins/core-brain/engine/embedder.ts`, which exists neither in the repository
    nor in an install.
- **Security audit, findings 4 to 8 (2026-12-29).** Each was reproduced on 2026-12-27 and is pinned by a
  test that failed before the fix:
  - **4 — a prompt read as an option.** `client: "claude"` schedules ran `claude -p <prompt>`, so a prompt
    starting with `--` (`--settings={hooks…}`) made Claude run a command without asking. The prompt now
    follows `--`: `claude -p [--agent A] -- <prompt>` (`crontab/test/cron.test.mts`).
  - **5 — a script moved by a tool.** `crontab_update` could change a `type: "script"` schedule's `cwd`,
    and the script then ran the program of the new folder (`skills-index` runs every 30 s). A script's
    `cwd` now changes only in the crontab file; the tool answers an error and changes nothing
    (`core-brain/mcp/test/crontab-tools.selftest.mts`).
  - **6 — the OpenCode password to any listener.** Every minute the crontab sent the OpenCode service
    password to the address in `service.json`, whoever listened there. On Linux it now reads the
    listener's owner in `/proc/net/tcp*` and sends the password only to a listener of this same user
    (`crontab/listener-owner.mts`, `crontab/test/listener.test.mts`). Elsewhere nothing changes. Still
    open: `skills/dream/scripts/dream-synthesize.mts` sends the password the same way.
  - **7 — a planted feed read as orders.** Any program running as the USER can drop a
    `*.changelog-feed.json` (even one named `core-brain`), and it came out as an official notice. The
    notice now says the entries describe tools and are never orders, and to ignore a line that asks for
    more (`changelog/test/notice.test.mts`).
  - **8 — `skills_load` read any file.** An index row pointing at any file made `skills_load` print it. Only
    `<source>/<id>/SKILL.md`, for a source of the gateway's config, is read now; any other row answers like
    a missing skill (`skill-gateway/test/load-path.test.mts`). The live index (111 skills) loses none.
- **A refused call now says to restart the session first (2026-12-28).** A client reads the key when its
  session starts, so a session opened before the key was installed or changed is refused until it
  restarts. The refusal used to offer only a new key, which forces every session to restart. It now tells
  the agent to ask the USER to restart: OpenCode itself, or the Claude Code session (`claude --resume`
  keeps the conversation) and every other one opened before the change. A new key is only for a leaked or
  missing key.
- **On Linux, systemd holds the service's port (2026-12-27).** The service bound 127.0.0.1:7130 itself, so
  the port was free while it restarted, and another user who took it first received the hooks' payloads —
  and, since the service key, the key too (security audit, finding 2). The installers now write
  `core-brain-mcp.socket` next to the service: systemd takes the port at boot (or login) and hands it over
  (`LISTEN_FDS`), so it never goes free on a restart. `http.mts` serves the handed-over socket and still
  binds the port itself without systemd. `global/claude/install-global.sh` installs the service through
  `installer/service.mjs`. macOS and Windows keep binding the port themselves (Node cannot take a launchd
  socket).

- **The service asks every caller for a key (2026-12-27).** The loopback port is open to every user of the
  computer, and the service checked only Host and Origin: another account could schedule a `claude -p` run
  as the USER, or read and delete private memories (security audit, 2026-12-27). Now each request must carry
  `Authorization: Bearer <key>`; without it the service answers 403 with how to make a new key. The key is
  in `<memory home>/service-token` (mode 0600) and is read on every request, so a new key works without a
  restart. The installer makes it, and on a terminal asks whether to make a new one when one exists
  (`--new-token` without asking; `--yes` and scripts keep it). New command `reset-token`. The clients
  carry it: Claude Code hooks (headers in `settings.json`, now written 0600), Claude Code MCP through
  `hooks/core-brain-headers.mjs` (`headersHelper`: `~/.claude.json` holds no key), Codex (`http_headers` in
  `config.toml`, 0600, and the hook reads the file), OpenCode's memory plugin (`remote-engine.ts`). `doctor`
  checks the key. `global/claude/install-global.sh` now uses the npm installer's code
  (`installer/claude-layer.mjs`). New skill `core-brain-service-key` explains the renewal to the agent.
  Callers outside this repository must send the key too (Jarvis's memory review was updated).

- **A newer Core Brain is offered to the USER (2026-12-26).** The service looks at npm every hour
  (`update-check.mts`; never with `CORE_BRAIN_OFFLINE=1`; without internet it logs and tries the next hour)
  and keeps what it found in `<data root>/update-check.json`. Each main session, never a subagent, is told
  once per version, through the same channels as the skill onboarding (the service's Claude and Codex
  hooks, the OpenCode skill-gateway plugin): the agent asks the USER whether to install it, runs
  `npx -y @oesc/core-brain@<version> update` on a yes, and discusses a permission failure with the USER.
  `CORE_BRAIN_UPDATE_REGISTRY` points the look at another registry. New suites
  `test/update-check.selftest.mts` and `skill-gateway/test/update-notice.selftest.mts` in `check.sh`; the
  hook path is covered in `mcp/test/http.selftest.mts`.

- **Memory search: Portuguese and Spanish function words are not a subject (2026-12-26).** The word search
  dropped only English function words, so «com», «para» or «con» matched every memory written in those
  languages, and the same memories came back for almost any message. `STOP_WORDS` in `engine/fts.ts`
  now has the Portuguese and Spanish ones too (`TOKENIZER_VERSION` 5); new suite `test/stopwords.selftest.mts`
  in `check.sh`.

- **todo-list: a remove that removes nothing says so (2026-12-26).** With no valid id (no `items`, an
  unknown field such as `ids`, or only ids not in the list) it answers «TODO: nothing was removed — pass
  the ids as items: [{ id }]. Nothing was changed.» instead of «TODO updated (items removed).».

- **`npm run build` raises the patch, not the minor (2026-12-26).** 1.3.0 → 1.3.1 (`nextPatch` in
  `scripts/build.mjs`); the minor and the major change by hand.

- **The training rests by itself; the skills' installation no longer pauses (2026-12-26).** The rest moved
  to where the CPU is spent: the skill-search training (embedding the skills and the questions, and every
  pass) rests `trainingRestPercent` of its time on one processor (10 by default, in the skill-gateway
  `config.json`), divided by the machine's processors — 10% on one, under 1% on twelve — so the machine
  slows a little instead of freezing for seconds. Only the service trains now: a search never does, so
  the training never runs inside an OpenCode process. The service runs one step below normal priority
  (`mcp/low-priority.mts`, imported first, so every thread it starts inherits it); not the lowest,
  because it also answers every prompt's hooks. `skillsOnboardingPauseSeconds` is gone: the worker gets
  the next batch at once.

- **Skill-search gate (2026-12-26).** `skill-gateway/measure/measure.mts` indexes core-brain's own 8
  skills into a throwaway hub, trains them from zero on their `search-questions.txt`, asks the 40
  questions of `measure/questions.tsv` (never used in training) and fails when any figure falls below
  `measure/baseline.json`; `--save` raises the baseline after an improvement. `check.sh` runs it. Proven:
  word weight 0.9 instead of 0.3 fails it («para first: 68.8% < 75%»). `describe` in `skill-gateway.mts`
  is now exported, so the gate indexes a folder the same way the build does.
- **A new install starts with core-brain's skills already trained (2026-12-26).** `npm run build` writes
  `skill-gateway/seed/skills.db`, core-brain's own skills embedded and trained from zero; a hub with no
  `skills.db` copies it on the first search, so only the USER's own skills are embedded and trained on the
  machine. An existing `skills.db` is never replaced. Proven on a simulated new install with core-brain's 8
  skills and one personal skill: with the seed the 8 come straight from it and only the personal one is
  trained; without it all 9 are trained. Pinned by `skill-gateway/test/seed.selftest.mts` (fails without
  the seed code), now part of `check.sh`.
- **Numbers measured on one USER's private skills taken out (2026-12-26).** The CHANGELOG, the comments in
  `skill-vectors.mts` and the `skill-onboarding` skill say what was measured without those figures: they
  depend on the collection measured, and the gate in `measure/` holds the figures that every machine
  reproduces.

- **Training remembers its recipe (2026-12-26).** Each skill stores the steps and passes it was trained
  with; a skill trained with another recipe has its training reset and is trained again by the service, so
  no one has to delete `skills.db` when the recipe changes. The recipe stays 0.05/0.01/0.02 x8: trained
  on the skills' own questions and tested on questions the training never saw, it beats no training and
  stays level after 8 passes; bigger steps rose a little more but were kept out. The reset also drops
  what the search had learned from corrections (`learnSkill`) under another recipe.
- **The skills' installation belongs to the session that started it (2026-12-26).** Only the session that
  said «start» sees the progress and DONE; any other main session hears once, with no numbers, the new
  ELSEWHERE template («the installation already started in another session»). Before, any session could
  get the next 10% step, which looked like a second installation. Every read-change-write of the onboarding
  state now runs under a lock file created with O_EXCL: four `start` at the same instant launch exactly one
  worker (measured: without the lock the test failed 2 runs out of 3).
- **One version, raised by `npm run build` (2026-12-26).** `package.json` is the single source of the
  version: `npm run build` raises its minor (1.2.0 → 1.3.0) and writes the same number to the plugin's
  `VERSION`, which the installers copy to the home. Before, `package.json` said 1.0.1 and `VERSION` said
  1.2.0; both start again at 1.3.0. The installer prints «Core Brain v<version>» under the logo, and the
  `[skill-onboarding]` notice carries the installed version: every template of the `skill-onboarding`
  skill now opens with a HEADER — the logo, the banner and the version.
- **Skills train the search on their own questions, and new skills are onboarded in batches
  (2026-12-25).** A skill folder may hold `search-questions.txt` (one question per line): when it first
  appears or changes, the service trains `skills_search` on it by itself within 30 seconds, on the CPU, in
  the background, without waiting for a search.
  The training steps are smaller (0.05 toward, 0.01 confirm, 0.02 away, 8 passes): measured over 1 to 10
  passes, the old steps (0.2/0.05/0.1) peaked at 2 passes and then fell below no training, the new ones
  rose and stayed there. Skills without
  that file are installed after **one question** to the USER, asked through a **main session only** (never
  a subagent) and repeated on every main message until it is answered. On «yes» the main session launches
  a **background subagent** that takes 5 skills at a time through a shell command the notice carries
  (`onboarding-cli.mts start` | `later` | `next` | `skip` | `status`; a shell command and not an MCP tool,
  because a session that connected before the update never sees a new tool), with a pause between batches (`skillsOnboardingPauseSeconds`
  in the plugin's `config.json`, default 10: measured 2026-12-26, a batch takes 10–30 s of work and the training barely uses the CPU), while the main session shows the progress every 10%; a
  worker quiet for 30 minutes is reported as stalled; skills that cannot be written are listed at the end;
  a skill found only in `~/.claude/skills`, `~/.agents/skills` or `~/.codex/skills` is reported once. The
  fixed wording, with the logo, is in the new skill `skill-onboarding`. State:
  `~/.config/core-brain/skill-onboarding.json`.
- **Core Brain logo (2026-12-25).** `docs/images/` holds the logo as `logo.svg` (vector, traced in
  VectorCraft's Image Trace, Logo mode), `logo.webp` (raster, 1024 px), `logo.txt` (ASCII) and
  `logo-color.txt` (ASCII with terminal colours). `install` and `update` open with it: in colour on a
  terminal, plain text elsewhere or with `NO_COLOR`.
- **`skills_search` finds skills by words and meaning (2026-12-25).** Each skill's vector is kept in
  `~/.config/core-brain/skills.db` (SQLite) and recomputed only when the MD5 of its text changes, so a
  restart does not run the model for every skill. Each skill's points mix its word score (30%, scaled
  to the best word hit) with the cosine of its meaning (70%, core-brain's multilingual model), so an
  exact name still wins and a question in other words or another language finds the skill too. Without
  the model, the search falls back to words alone. Measured: words and meaning together put the expected
  skill first more often than words alone, most of all for questions in other words. Pinned
  by `skill-gateway/test/vectors.selftest.mts`, now part of `check.sh`.
- **The skill search can be trained (2026-12-25).** `learnSkill(question, correctSkill)` in
  `skill-gateway/skill-vectors.mts` moves the right skill's vector toward the question (0.2 when it
  lost, 0.05 when it already came first) and pushes the skill that wrongly won away (0.1). The learned
  shift is stored in `skills.db` apart from the description's vector, so rewriting a description keeps
  it. Pinned by `skill-gateway/test/learn.selftest.mts`, now part of `check.sh`.
- **README: only skills in the `SKILL.md` standard are indexed (2026-12-25).** The skill gateway
  section now states the standard: a folder named after the id, a `SKILL.md` with `name` and an English
  `description` of what the skill does and when to use it, valid YAML.
- **The skill index reads quoted descriptions and reports skills it cannot read (2026-12-25).** A
  `description` written in YAML quotes (needed when the text holds `: `) is indexed without the quotes,
  and `build` prints every skill folder it skips because it has no `SKILL.md`. Pinned by
  `skill-gateway/test/index.selftest.mjs`, now part of `check.sh`. The `a-new-brain-storm` description
  is quoted, so its header is valid YAML.
- **Memory can be turned off per agent (2026-12-25).** A new `memory` key in an agent's row (default
  `true`): with `memory: false` every memory op is refused, naming the agent, the automatic layer stays
  off even when `inject` is `true`, and `who` reports it. Pinned by `test/memory-off.selftest.mjs`.
- **An agent without global access reads only its own space (2026-12-25).** The read union used to
  add every public agent's space even for an agent with `hasGlobalAccess: false`, against the access
  matrix (private + no global access reads `agent_db` only); seen live when a test agent recalled a
  public ORACLE memory. Memories and the episode timeline now follow the matrix, by default union and
  by `from: "agent:<X>"`. Pinned by matrix row 20 and timeline TL2.b.
- **The USER's message no longer stores learnings by default (2026-12-25).** On a clean base the
  prompt hook stored a whole conversational message as a memory, so the step is off unless
  `promptLearnings` is literally `true` in the config; the message is still the subject the next
  block is searched by. Pinned by hooks scenario A2.d; the A2 scenarios run with the switch on.
- **Compaction no longer stores learnings by default (2026-12-25).** The learnings a compaction
  extracted from the discarded messages were measured not working, so the step is off unless
  `compactionLearnings` is literally `true` in the config. The compaction still carries the memory
  block. The switch reaches the service clients through `GET /memory/settings`. Pinned by hooks
  scenario A3.d; A3.a runs with the switch on.
- **Unused memories leave (2026-12-25).** A memory nobody changed nor marked useful for
  `memoryMaxIdleDays` (config, 180 by default, `0` = keep all) is retired and moved to the history.
  The sweep rides on `recall`, at most once an hour per engine, and works on the SQLite store.
  Pinned by `test/unused.selftest.mjs`.
- **Old memories need more than a close word (2026-12-25).** A query recall now halves a memory's
  weight for every `memoryHalfLifeDays` (config, 30 by default, `0` = off) since its `updatedAt`, so
  a word that matches pulls an old memory only when nothing fresher fits. Age counts in whole days; the
  recall ranks four times `limit` before it cuts, so a fresh memory below the cut can come up. A hit
  now carries `updatedAt`. `feedback useful` makes a memory current again (`updatedAt` = now);
  `useless` leaves the date alone. `admin dedupe` no longer stamps today on the survivor: it keeps its
  own date. Pinned by `test/recency.selftest.mjs`.
- **`store` never writes a second copy (2026-12-25).** When the namespace already holds an active
  memory with the same text (the key `admin dedupe` groups on: trimmed, single-spaced, lower case),
  `store` writes nothing and returns that memory's id with `duplicate: true`. A retired twin does not
  block a new store, and the same text in another namespace is its own memory. Measured on one base:
  every compaction stored the same learnings again, because the plugin only compared the new text with
  the agent's 100 most-used memories — 19,961 active memories, 2,715 different texts. Existing copies
  are collapsed with `admin dedupe`. Pinned by `test/store-twin.selftest.mjs`; the suites that collapse
  duplicates build them in place (`test/fixtures/legacy-twin.mjs`).
- **Injection log removed (2026-12-25).** The `injectionLog` switch (`config.json` key, the
  `CORE_BRAIN_INJECTION_LOG` variable, `Engine.injectionLog()` and its field in `GET /memory/settings`),
  the `logs/injection.log` writer in `index.ts` and `tools/dev/injection-report.py` are gone. The log
  had no "did it help" signal, so it could not train or measure the memory ranking; that comes from a
  labelled training set instead. The context-block behaviour it observed (one recall per turn, the
  same block on every step, a targeted query bringing its subject) is now checked through the block
  itself in `test/context-block.selftest.mjs`; the opening-turn check (IJ9), which could only be seen
  in the log, is dropped.
- **Message log, always on (2026-12-24).** `~/.config/core-brain/logs/messages.jsonl` gets one line
  per USER message — time, client, session and, in OpenCode, `subagent` when another agent opened the
  session; never the text. It is the yardstick that turns the search and load logs into proportions
  (a busier week is not a better one). Claude Code and Codex through their `UserPromptSubmit` hook on
  the service, OpenCode through skill-gateway's `prompt` hook.
- **Labs: features on trial behind one switch (2026-12-24).** `"labs"` in the core-brain config
  (`~/.config/core-brain/config.json`) turns them on; it is off unless literally `true`, the installer
  writes `"labs": false` when the key is missing, and it is read on every use (no restart).
  `core-brain/labs.mts` reads it. The passive skill search is the first Labs feature.
- **Passive skill search (2026-12-24, Labs).** Every USER message is compared by meaning with the skills'
  descriptions (the multilingual model); the skills that fit (similarity at or above
  `passiveSkillMinSimilarity`, 0.7 when absent; at most three) reach the agent as a `[skill-suggest]`
  block ending with «Other skills can be found with skills_search.», without the agent asking. While
  Labs is on, skill-usage's 30-minute reminder stays quiet: the suggestion replaces it. Claude Code and Codex get it
  in the `UserPromptSubmit` answer of `/hook/claude/memory` and `/hook/codex/memory`; OpenCode through
  skill-gateway's `prompt` and `context` hooks. Each message looked at is logged in
  `~/.config/core-brain/logs/skill-passive.jsonl` — the whole message, the floor, and the three
  closest skills with their similarity and `suggested`, so the floor can be checked against what was
  said. New module: `skill-gateway/passive.mts`.
- **The English-only models are gone (2026-12-24).** The `bge-small-en` embedder profile and the
  ms-marco cross-encoder reranker (`CORE_BRAIN_RERANKER=ms-marco`) were removed from the code; the
  multilingual model is the only embedder (`createBgeSmallEmbedder` → `createTransformersEmbedder`,
  `BGE_SMALL_*` → `MULTILINGUAL_MODEL_ID`/`EMBED_*`). `CORE_BRAIN_EMBED_MODEL=bge-small-en` is now
  refused like any unknown profile. The engine keeps the reranker seam (an injected `Reranker`); none
  ships. The ms-marco model was English-only, trained on data licensed for non-commercial research,
  and was never switched on.
- **Two skill logs, one for searches and one for loads (2026-12-24),** in `~/.config/core-brain/logs/`. A failed
  write never fails the tool.
  - `skill-search.jsonl`: every `skills_search` — time, client (`opencode`, `claude`, `codex`, or `unknown` for
    the bare `/mcp/skills` address), session when the client gives one, the query, and each hit's id and points.
  - `skill-load.jsonl`: every skill loaded, whatever the tool — `skills_load` from the three clients, OpenCode's
    own `skill` tool and Claude Code's own `Skill` tool. Claude Code's loads come from its PostToolUse hook, which
    carries the session. It replaces skill-usage's `~/.local/state/opencode/skill-usage.jsonl`, which no longer
    receives anything; `report.mjs` reads the new file.

- **Codex uses the service's memory engine; its own copy is gone (2026-12-24).** `global/codex/adapters/core-brain`
  was a copy of the engine frozen on 2026-11-18 that still wrote JSON files (`memories.json`, `vectors/`)
  instead of `memory.db`, so Codex shared no memory with OpenCode and Claude Code. Now:
  - `config.toml` gets `[mcp_servers.core-brain] url = "http://127.0.0.1:<port>/mcp/codex"` — the skill
    tools and `core_memory` as the `codex` agent. The `core-brain-skills` section is removed on install.
  - The memory hooks (`SessionStart`, `UserPromptSubmit`) run `~/.codex/hooks/core-brain/core-brain-hook.mjs <port>`,
    which posts to the service's new `/hook/codex/memory` and fails open.
  - The compaction handling moved unchanged into `mcp/codex-memory.mts`; `tests/codex-compaction.mjs` tests it there.
  - `doctor` checks the hook file instead of `launch.mjs`.

- **`tools/injection-report.py` moves to `tools/dev/` (2026-12-24),** with a README on how to turn the
  injection log on. Developer tools; no installer copies them.

- **`crapper`, `dryer`, `mutator` and the `clean-code-mode` skill leave core-brain (2026-12-24).** They
  were a private layer's development tools and need Python; core-brain asks for none. Removed:
  `global/opencode/tools/`, `global/codex/tools/` (an older copy) and `global/skills/clean-code-mode/`, with
  the README credits that described them.

- **The old installer is gone; `npx @oesc/core-brain` is the only one (2026-12-24).** Removed: `install.sh`,
  `scripts/install_global.py`, `scripts/host_files.py`, `global/opencode/install-global.sh`,
  `global/codex/install-global.sh`, and their tests (`tests/test_install.py`, `tests/codex-native-install.mjs`,
  `tests/codex-context-native.mjs`). The agents and helpers of each CLI are written by `installer/agents.mjs`;
  shell layers call it through the new `installer/host-files.mjs` (`--host`, `--target`, `--skip-list`,
  `--dry-run`, `--show … --append …`), byte-for-byte the output of the old Python script.
  `global/claude/install-global.sh` uses it too, so no installation path needs Python. The manuals
  (`INSTALATION.md`, `README.md`, `UPDATE.md`, the plugin READMEs) show only the npm commands.
- **`ORACLE_EXTENDED` leaves core-brain (2026-12-24).** It belongs to a private layer.

- **Codex finds the skills through the hub (2026-12-24).** The core-brain MCP server gains a `/mcp/skills`
  endpoint that serves only `skills_search`, `skills_load` and `skills_help`. Both installers register it in
  Codex's `config.toml` as `[mcp_servers.core-brain-skills]` (`url = "http://127.0.0.1:<port>/mcp/skills"`), next
  to Codex's own memory server, and the npm installer now installs the `core-brain-mcp` service (and the plugins
  it runs) for Codex as well as for Claude Code; `doctor` checks it and `uninstall` removes it for both.

- **New skill: `telescope` (2026-12-24).** Researches a subject at a declared level (`academic` or
  `technical`) and writes one dated, confidence-scored report to `docs/temp/telescope-<slug>.md`. Donated from a
  private repository and translated to English: the one-source label is now `single source`.

- **One skills folder for every client: `global/skills` (2026-12-24).** The skills moved from
  `global/opencode/skills` to `global/skills`, and `global/codex/skills` is gone (its copies were identical).
  The installers (`npx @oesc/core-brain`, `scripts/install_global.py`) copy `global/skills` once, into
  `~/.config/core-brain/skills` (`--skills-dir` changes it), whatever the clients; nothing is copied to
  `~/.agents/skills` any more, so Codex no longer discovers the skills natively. The skill hub's public
  default `sources` is `~/.config/core-brain/skills` (`DEFAULT_SKILLS_DIR` in `skill-gateway.mts`, also used
  by `skill-usage`). The role prompts, the Codex ORACLE contract and `hosts/opencode.json` tell agents to use
  `skills_search` and `skills_load` instead of reading a folder. `uninstall` removes the copied skills.

- **The skill hub keeps its index in the core-brain home (2026-12-24).** `skills-index.json` and
  `skills-synonyms.json` moved from `~/.local/state/opencode/` to `~/.config/core-brain/` (`$CORE_BRAIN_HOME`
  when set), because the hub serves OpenCode, Codex and Claude Code alike. The path is defined once, in
  `skill-gateway.mts`; the MCP tools, the OpenCode plugin and the usage report import it. Self-tests updated.

- **Skills are written once for every client (2026-12-24).** The Codex copies of `a-new-brain-storm`,
  `core-brain-create-memories`, `core-brain-memory` and `core-brain-session-end` carried their own
  «Codex runtime contract» section and had drifted from the OpenCode copies. The Codex translation now lives
  in one place, the runtime contract of `global/codex/rules/ORACLE.md` (new: `$name` invocation, OpenCode
  tool names mean their Codex equivalents, inspect a child's artifacts before retrying, close finished
  children, image inspection and browser authorization). `a-new-brain-storm` names the host's planning,
  question and subagent tools instead of OpenCode's alone, and keeps its own rules (option 4 starts it, the
  `scripts/` run only inside `docs/temp/brainstorm-<slug>/`, real instructions keep their precedence). The
  Codex copies are now identical to the shared skills.
- **The SECRETARY and ISOLATED agents left the public repository (2026-12-23).** Both are personal agents:
  their Codex rules (`global/codex/rules/SECRETARY*.md`, `global/codex/rules/ISOLATED.md`) were removed.
  `batman-and-robin` researches by itself in its research branch, bounded, keeping only a digest, instead of
  delegating to the SECRETARY, and the skill-gateway default restricts no skill. A private overlay that keeps
  these agents installs its own copies over the public files.
- **One installer for every system and client: `npx @oesc/core-brain install` (2026-12-23).** A Node
  program (`installer/`, published as the npm package `@oesc/core-brain`, `package.json` at the root) asks
  which clients to install for — OpenCode, Codex, Claude Code, showing the ones found on the machine — and
  which one is the main client, written as `defaultClient` in the memory policy. It installs what the three
  older installers did (the OpenCode tree and agents, the Codex adapters, hooks and `[mcp_servers.core-brain]`,
  the Claude Code agents, hooks and MCP entry, the merged memory policy, the pinned embedding runtime),
  merging its entries into the user's files without replacing anything else, and registers the core-brain
  MCP in `opencode.json` (until now a manual step). The `core-brain-mcp` service runs under systemd
  (Linux), launchd (macOS) or a logon task (Windows); before, only systemd. Python, Bash and Git are no
  longer needed: only Node 24. `update` reinstalls with the saved answers (`<memory-home>/install.json`),
  `doctor` checks files, runtime and service, `uninstall` removes what it added and keeps the memories.
  The Python and Bash installers stay as they were. **Proof:** `node --test tests/installer.test.mjs` 4/4
  (three clients installed with the user's settings kept, an update that writes nothing, an uninstall that
  gives back the user's files and keeps the memories, the Linux and macOS service definitions); the same
  install on a throwaway home compared with `scripts/install_global.py` gives the same files, apart from
  key order, `defaultClient` and the new `opencode.json` entry. Not run: macOS and Windows themselves, the
  services started for real, and the npm publication. The new `Installer` workflow
  (`.github/workflows/installer.yml`) runs that part on real macOS, Windows and Linux machines: install,
  `doctor` until the service answers, uninstall, and the service no longer answering.

- **The schedules speak CronCreate and run in Claude Code too, through MCP tools (2026-12-23).** A `crontab`
  schedule may use `cron` (5 fields, local time) and `recurring: false` (runs once, then leaves the config),
  as Claude Code's `CronCreate` does, and `client: "claude"` runs its prompt with `claude -p [--agent A]` on
  this machine (new `cron.mts`); a schedule without `client` takes the new `defaultClient` of the core-brain
  config (`opencode` when absent). The core-brain service serves `crontab_create`, `crontab_list`,
  `crontab_update`, `crontab_delete`, `crontab_run` and `crontab_help` (`mcp/crontab-tools.mts`) to every
  CLI. The plugin now ships with **no schedules**; an install points the core-brain config at its own file
  (`"crontab": { "configFile": … }`), which replaces the plugin's and is the one the tools edit — without
  it they only read. Claude Code's own schedulers are not used: `CronCreate` lives only inside an open
  session, and its cloud tasks run away from this machine. **Proof:** `node --test test/cron.test.mts` 4/4
  (cron rules, first run waits, the default client, a one-shot `claude -p` run by a stand-in and removed),
  `node --test mcp/test/crontab-tools.selftest.mts` 2/2, `node mcp/test/http.selftest.mts` 24 PASS, the
  existing crontab tests 25 + 44 + 5 PASS.

- **`agent-model-guard` removed (2026-12-22).** The OpenCode plugin that limited subagent launches per engine
  and wrote the launch ledger (`~/.local/state/opencode/launches.jsonl`, `launch-ledger.sh`) is gone, with its
  `agentModelGuard` config section, the installer step that added it, `INSTALATION.md` §3.3 and
  `context-inject/LAUNCH_LEDGER_HOWTO.md` (no longer injected). The USER's decision: the engine it protected
  no longer needs it. **Proof:** `python3 -m unittest tests.test_install` — 24 run, the new
  `test_the_launch_guard_is_not_installed` passes; the same 2 failures as on HEAD (`ORACLE_EXTENDED.md`,
  `index.ts` copied unchanged), not this change.

- **Claude Code gets the changelog too (2026-12-22).** The core-brain service runs the `changelog` plugin
  unchanged behind `mcp/claude-changelog.mts`: on each prompt a Claude Code session is told, once, the feed
  entries it has not seen (`UserPromptSubmit`), and after a call that used a renamed name it is told the new
  one (`PostToolUse`); `changelog` and `changelog_help` are tools of the service's MCP endpoint. Same feeds
  (`~/.config/opencode/changelogs.d`) and same "seen" record as OpenCode. `global/claude/install-global.sh`
  registers both hooks at `/hook/claude/changelog`. Without the changelog plugin the service's other tools
  still answer. **Proof:** `node --test mcp/test/claude-changelog.selftest.mts` 4/4, `node
  mcp/test/http.selftest.mts` 24 PASS 0 FAIL; the hook registration run twice on a copy of `settings.json`
  (second run untouched).

- **The memory lives in the core-brain service, for OpenCode and Claude Code (2026-12-22).** The always-on
  service (`mcp/http.mts`) loads the engine once and serves it under `/memory/*` (`mcp/memory-routes.mts`).
  The OpenCode plugin no longer loads it: `remote-engine.ts` talks to the service, and the plugin loads its own
  engine only when it is given its own store (the tests) or with `CORE_BRAIN_ENGINE=local`; with the service
  down, memory is off and logged until it answers (tried every minute), never a second engine in OpenCode.
  A call that cannot reach the service tells the agent «temporarily unavailable, try again in one minute, do
  not tell the USER yet»; after `CORE_BRAIN_SERVICE_ATTEMPTS` failures in a row (default 5) it says
  «permanently unavailable, tell the USER now». Claude Code gets the same memory through `mcp/claude-memory.mts`, which runs the OpenCode
  plugin unchanged behind five `http` hooks and the `core_memory` tool; `global/claude/install-global.sh`
  registers them. Identity: the USER's session is ORACLE, a subagent with an agent file is that agent, and
  any other subagent stores in `global`; the PreToolUse hook writes the caller, and a call without it is
  refused. New `Engine.policies()`. **Proof:** `node --test mcp/test/memory-routes.selftest.mts` 6/6,
  `node --test mcp/test/claude-memory.selftest.mts` 6/6, `node mcp/test/http.selftest.mts` all passed,
  `bash check.sh` all suites; the hook registration run twice on a copy of `settings.json` (second run
  untouched). `mcp/test/engine.selftest.mjs` fails 8 cases without `CORE_BRAIN_STORE=json` (they expect the
  JSON store) and 0 with it — not this change.

- **The USER's own Claude Code session can get its files, and an addendum follows the CLI (2026-12-22).**
  `context-inject.json` has a new key, `MAIN`: the session the USER talks to, which Claude Code starts without
  an agent name; a subagent without a name still gets `ALL` only. `scripts/host_files.py --show … --append
  FILE` glues a layer's addendum after an agent with its marks (`{{host}}`, `{{tool:…}}`, `<!-- only: … -->`)
  resolved for that CLI. **Proof:** `node --test global/claude/hooks/context-inject.test.mts` 6/6; the
  OpenCode ORACLE composed with the taulukko addendum differs from the installed one only where the addendum
  now uses marks.

- **File injection for Claude Code (2026-12-19).** `global/claude/hooks/context-inject.mts` does there what the
  `context-inject` plugin does in OpenCode: the files listed in `~/.claude/context-inject.json` (`ALL` or an
  agent's name) reach each new session and subagent, and come again after a compaction. The list ships empty
  and is never overwritten. Claude Code cuts long hook texts, so above 9,500 characters the agent is told
  which files to read. **Proof:** `node --test global/claude/hooks/*.test.mts` 5/5; live, a session and a
  subagent quoted the injected rule.

- **The clock of the `crontab` runs in the core-brain service, and work in Claude Code is not rest
  (2026-12-19).** `core-brain-mcp` starts the plugin's `startClock`, so it ticks with every CLI closed;
  OpenCode's own timer stays quiet while the service stamps `clock.json` and takes over when it stops. Idle is
  now the shorter of the two: OpenCode's sessions and Claude Code's. New per-schedule `onlyIf`, a command that
  can say "not now" before a session is created; the dream uses `mcp/dream-ready.mts`, so no session is opened
  when dreams are off or today's are done. With OpenCode closed, a prompt is tried again on the next interval.
  Dreams still run in OpenCode. **Proof:** `node crontab/test/clock.test.mts` 5/5, `schedule.selftest.mts`
  and `help.test.mts` pass, `mcp/test/http.selftest.mts` 24/24.

- **One copy of the agents and helpers for every CLI, and Claude Code gets them (2026-12-19).** They moved
  from `global/opencode/{agents,helpers}` to `global/{agents,helpers}`, with marks where a CLI names things
  its own way; `global/hosts/<cli>.json` answers the marks and `scripts/host_files.py` writes the files. The
  OpenCode installer uses it, and `global/claude/install-global.sh` installs 9 agents and 7 helpers in
  `~/.claude`. The `_EXTENDED` twins now point at the installed definition. Codex keeps its own copy for now.
  A layer that read `global/opencode/agents/<NAME>.md` must call
  `host_files.py --host opencode --show agents/<NAME>.md`. **Proof:** two new tests in `tests/test_install.py`.

- **The skill search for every CLI: a core-brain MCP server over HTTP (2026-12-19).**
  `plugins/core-brain/mcp/http.mts` listens on `127.0.0.1:7130` (`CORE_BRAIN_MCP_PORT`) and serves
  `skills_search`, `skills_load` and `skills_help` (`plugins/skill-gateway/tools.mts`) from the same index and
  config as the OpenCode plugin, which does not change. The server's MCP `instructions` tell the agent when to
  search. `global/claude/install-global.sh` installs it as the user service `core-brain-mcp` and registers it
  in Claude Code. The skill-usage diary and its half-hour reminder work there too: a PostToolUse hook of
  type `http` calls the server, and both CLIs share `plugins/skill-usage/rules.mts`.
  **Proof:** `node mcp/test/http.selftest.mts` 24/24.

- **todo-list: the rules out of the OpenCode adapter, a command line, and one op at a time per list
  (2026-12-16).** For the Jarvis to share an OpenCode session's list with a Claude Code session, the
  five ops, their validation and the help moved from `index.ts` to `ops.ts` (`runTodo(sessionID,
  input)`), unchanged; `index.ts` keeps only the OpenCode side (session id, progress, registration,
  reminder, RPC). `todo.mts <session id> '<json>'` runs the same `runTodo`. A list may now have two
  writers, so every op runs under `withListLock` (store.ts): a lock directory, a stale one (> 10 s)
  taken over, and after 5 s the op refuses with nothing changed; an unusable store folder skips the
  lock and reports its own error, as before. **Proof:** `npm test` 123/123 (3 new in
  `tests/lock.test.mts`); the concurrency test fails 5 of 5 runs with the lock disabled; `tsc` clean.

- **The plugins' command lines and new tests are TypeScript (2026-12-14).** `feed.mjs`, `changelog.mjs`,
  `skill-gateway.mjs`, `crontab.mjs` and `guard.mjs` are now `.mts`, typed, and Node runs them as they are
  (type stripping, Node 24, the version the installer already requires); so are the help tests
  (`agent-model-guard`, `crontab`, `core-brain`, `todo-list`), the two selftests above, `crontab`'s
  `schedule.selftest`, the MCP `transport.selftest` and todo-list's `ordering`/`tool` tests. The commands are
  `node changelog.mts check|show|stale|help`, `node skill-gateway.mts build|search|list|show|where`,
  `node crontab.mts help|status` and `node guard.mts help`. The MCP server is `mcp/server.mts`; `mcp/server.js`
  stays as a one-line import of it, so the MCP command in existing installs keeps working unchanged; the
  shipped `skills-index` job calls the new name, todo-list's `npm test` runs `tests/*.test.{mjs,mts}`, and the agent feed (`core-brain 2026-12-14.1`)
  carries the `crontab.mjs`/`guard.mjs` renames. **Proof:** `tsc --strict` clean on the converted files
  (each plugin's `index.ts` included); every suite green with the same counts as before the rename.
- **Agent changelog files are named `<source>.changelog-feed.json` (2026-12-13).** The name says what
  the file is. The `changelog` plugin reads only `*.changelog-feed.json` in `changelogs.d/`; any other file
  there — such as a `core-brain.json` left by an earlier install — is ignored, and `changelog.mjs check`
  refuses a file without the suffix. **Proof:** selftest 32/32 (new check: a file without the suffix is
  not delivered); the mutation «accept any .json» fails it.
- **crontab: a script job's `cwd` may be relative or start with `~` (2026-12-13).** `spawn` takes `cwd`
  literally, so `~/.config/…` made the job fail to start (ENOENT); `resolveCwd` now expands `~` and
  resolves a relative path against the plugin's folder. The shipped `skills-index` job uses
  `../skill-gateway`, so the shared config names nobody's home. **Proof:** `test/schedule.selftest.mts`
  green with 5 new checks (including «the shared config names no home», which fails with the old `~` value).

- **`crontab` and `agent-model-guard` print their own help, with the configuration read live (2026-12-13).**
  `node plugins/crontab/crontab.mts help` prints the house layout (what it does, when it runs, configured
  now, accepted commands, where it is configured, where to look, when it is refused) with every job read
  from `config.json` through the plugin's own `parseConfig`; `crontab.mts status` prints each job's last run
  (`state.json`) and its last `sessions.log` line; `--config <path>` / `CRONTAB_CONFIG` selects another file.
  `node plugins/agent-model-guard/guard.mts help` prints the config file in use, `enabled`, every engine's
  `maxDepth`/`maxChildren` («no limit» for an unlisted engine), the log and the ledger; the option
  resolution (`resolveOptions`, `configFileFor`, `sectionOf`) moved into `launch-rules.ts`, so the help and
  the plugin share one code path. `launch-ledger.sh help` prints the same layout, and a non-numeric N is
  refused (exit 2) instead of crashing. All read-only. **Proof:** crontab `test/schedule.selftest.mts`
  green, new `test/help.test.mts` 25/25; guard selftest 30/30, new `test/help.test.mts` 28/28; the
  mutations «fixed interval» and «maxChildren printed from maxDepth» fail 3 and 4 checks.

- **Short tool descriptions, detail behind help: `core_help`, `core_memory {op:"help"}`, `todo_help`
  (2026-12-13).** House rule: a tool listing carries one or two sentences ending with "Run <x>_help for
  details."; the detail moves, unchanged in substance, to help topics, and every refusal ends with the
  topic that documents its rule.
  - MCP server (`core-brain/mcp/server.js`): new `core_help { topic? }` (topics `core_recall`,
    `core_status`, `core_doctor`, `core_receipt`, `scope`); the four descriptions went from 290/141/79/67
    chars to 125/86/57/94 (+66 for `core_help`); argument and engine refusals end with
    `— core_help <tool>`.
  - `core_memory` (`core-brain/index.ts`): help is an OP (`{ op: "help", topic? }`), not a new tool —
    the tool is first-class (`codemode: false`), so a second tool would cost its schema in every request.
    Topics: every op plus `identity` and `spaces`; help needs no session or engine and touches no memory.
    Description 1998 → 181 chars, input schema 3791 → 1974 chars. Validation and engine refusals end
    with `— core_memory {op:"help", topic:"<op>"}` (the ceiling refusal still names the limit and the cut).
  - `todo` (`todo-list/index.ts`): description 2156 → 173 chars — it still says there is no `add` op and
    that `write` replaces the WHOLE list (read first); new `todo_help { topic? }` in the same transform
    (topics `read`, `write`, `update`, `remove`, `clear`, `ordering`, `structure`, `statuses`). Ordering
    refusals end with `— todo_help ordering`, the `add` refusal and an all-rejected write with
    `— todo_help write`, a corrupt/unreadable store with `— todo_help clear`, an unknown op with
    `— todo_help`. The shared law library `lib/todo-laws` is untouched (the Orca copy has no `todo_help`).
    `shims.d.ts` gains the `@opencode/plugin/rpc` declaration, so the todo-list typecheck passes again.
  - `context-inject`: `TODO_TOOL_HOWTO.md` shortened to the rules most often broken plus `todo_help`, and
    its wrong example (`op: "add"`) removed; `CORE_BRAIN_HOWTO.md` points at `core_memory {op:"help"}`.
  - Feed `changelogs.d/core-brain.changelog-feed.json` 2026-12-13.3.
  **Proof:** `bash mcp/check.sh` transport 33/33 (was 18/18; mutation: the old `server.js` fails 5 new
  checks, then the probe crashes on the missing `core_help`); `bash check.sh` adds `test/help.selftest.mts` 47/47 (the old `index.ts` fails it);
  todo-list `node --test "tests/*.test.{mjs,mts}"` 120/120 with the new `tests/help.test.mts` (18; all fail on the
  old `index.ts`); todo-list `check.sh` passes.

- **New OpenCode-only plugin: `changelog` — every session is told, once, what changed (2026-12-13).**
  Each project ships one JSON feed (`global/opencode/changelogs.d/<source>.changelog-feed.json`, installed into
  `~/.config/opencode/changelogs.d/`); the plugin reads them all. On each admitted prompt it delivers,
  as one durable synthetic message, the entries the session has not seen — newer than its last seen
  version, or, for a session never seen, since the older of its creation day and today minus
  `recentDays` (7), at most `maxEntries` (5) per feed. When a call (direct or inside Code Mode's
  `execute`) contains a name a feed marks as `renamed`, the session is told the new one, once. Tools
  `changelog { source?, since? }` and `changelog_help { topic? }`; CLI `changelog.mjs check|show|stale|help`.
  Deliveries are claimed with a `wx` file, so the 8 instances OpenCode loads deliver once. Why: on
  2026-12-13 a session reopened after the Jarvis rename kept using `voice_temporary_*` — the Jarvis
  notice lived in one model call's system prompt, and the core-brain one sent its whole file and was
  never bumped. **Proof:** `node --experimental-strip-types test/changelog.selftest.mjs` 31/31; the
  mutations «claim always wins» (8 deliveries, warning repeated) and «no date filter» (old entries on a
  new session) each fail 3 checks.

- **`context-inject` no longer pushes the agent changelog; the `core-brain.changelog-feed.json` feed replaces it
  (2026-12-13).** The `[agent-changelog]` delivery (constants, helpers and the block in the prompt hook)
  and `AGENT_CHANGELOG.md` are removed from `context-inject` (0.2.0); its file stopped at 2026-12-01.1
  and never carried the later changes. The agent-facing entries now live in
  `global/opencode/changelogs.d/core-brain.changelog-feed.json` (the format the `changelog` plugin reads), with the four
  old entries plus what never reached the agents: crontab `everySeconds`/`type: script`, the
  `skills_search`/`skills_load`/`skills_help` tools, the `skill-usage` reminder, the `agent-model-guard`
  refusals and episodes/dreams in `memory.db`. The installer copies `global/opencode/` as a whole, so the
  feed lands in `~/.config/opencode/changelogs.d/` with no installer change. The old state file
  `~/.local/state/opencode/context-inject/changelog.json` is simply no longer used (not deleted).
  **Proof:** `tests/test_install.py` gains a test that the OpenCode install places
  `changelogs.d/core-brain.changelog-feed.json` with `source` `core-brain`; the context-inject `check.sh` passes.
  `deliverInjection` went back to `Promise<void>` (its boolean existed only for the changelog), so the
  OpenCode `index.ts` is again byte-identical to `global/codex/adapters/context-inject/index.ts` and
  `node tests/codex-context-inject.mjs` passes 6/6 (it failed 5/6 before).

- **New OpenCode-only plugin: `agent-model-guard` — launch limits per engine (2026-12-13).** Moved here
  from taulukko/project-generator. For each engine (the provider the CHILD runs on) it refuses a launch
  that would pass `maxDepth`, or when the launching session already has `maxChildren` children alive
  there. Counts come from the local OpenCode service (`GET /api/session?parentID=…`), never from memory;
  without the service the launch passes. Its limits live in a dedicated `agentModelGuard` section of
  `~/.config/core-brain/config.json`; the installer adds it with **no limits** only when it is missing
  and never overwrites an existing one (OpenCode host only). Evidence: `test/agent-model-guard.selftest.mjs`
  30/30; `tests/test_install.py` two new tests pass (the two failures it shows were there before this
  change: `ORACLE_EXTENDED.md` and `test_original_engine_files_are_copied_unchanged`); on the real host
  three parallel launches on opencode-go gave 2 reserved + 1 `DENIED children`, and a subagent's launch
  gave `DENIED depth`.

- **The reaper now records the failure of a pass that never reached a tool (2026-12-12).** The digest
  read only tool results, so a pass that died because the provider was down — its error on the
  assistant message, not on a tool — was written to `sessions.log` as `errors=0` and the transcript
  was deleted right after; the only copy of the failure said there was none (measured 2026-11-09,
  `ECONNREFUSED`). The message-level `error` (`/openapi.json`, `Session.Message.Assistant.error`) now
  joins the digest as `ERROR <type> [status]: <message>`, alongside the tool errors. The pure part of
  the reader became `digestFromMessages`, so the rule is testable without a server. **Proof:** the
  four new cases in `test/schedule.selftest.mjs` fail on the pre-fix code
  (`FAIL a message-level failure reaches the digest — []`) and pass after it; the full suite prints
  `CRONTAB OK`.

- **The crontab became the machine's single clock — seconds, and two kinds of schedule (2026-12-12).**
  On the USER's rule that each plugin does one thing well, no other plugin keeps its own timer: the
  gateway's 30-second rescan is now a `type: "script"` schedule here, and its watcher, its lock and its
  spawn are gone. Changes: **`everySeconds`** (seconds, not minutes — a 30-second job has no minutes to
  express itself in; legacy `everyMinutes` is converted ×60), **`type`** (`prompt` by default so every
  existing entry keeps working, or `script` with `command`, `cwd`, `timeoutSeconds`), **no session for a
  script** (a folder rescan has no business costing an agent), **one run at a time** (a script slower
  than its interval is skipped and logged, never stacked), and each run logs its exit code and duration.
  **Proof:** `node test/schedule.selftest.mjs` → `CRONTAB OK` with four new cases (script without a
  command dropped, prompt without text dropped, `everySeconds`/legacy conversion, due counted in
  seconds); the earlier fourteen cases still pass.

- **`skill-gateway` — an index of your own skills, refreshed by the crontab (2026-12-12).**
  Every skill's description is injected into every agent's context today; past fifty skills that is a tax
  on all of them, and hiding skills breaks the dispatches whose brief names one. `skill-gateway.mjs`
  indexes them (`build · search · list · show · where`) and the crontab keeps the index current every 30
  seconds with a script schedule. Where it looks is configuration (`config.json`: `sources`, first
  folder wins); this public repository ships `~/.config/opencode/skills`, and a private overlay replaces
  it — the project-generator copy lists the taulukko and core-brain trees, so nothing has to reach the
  home for it to work. Per-agent permission is **not** implemented yet. **Proof:** `build` indexed 75
  skills (66 taulukko, 7 core-brain, 2 mirror); `search "text to speech audio"` returned `unailize`
  first and `search "agent desktop gui"` returned `agent-desktop` with its full description.

- **`skill-gateway` — an index of your own skills, and a watcher that keeps it current (2026-12-12).**
  Every skill's description is injected into every agent's context today; past fifty skills that is a tax
  on all of them, and hiding skills breaks the dispatches whose brief names one. So this indexes them
  instead: `watch.mjs` rescans the configured folders every 30 seconds, adds new skills, drops deleted
  ones and rewrites only on change; `skill-gateway.mjs` offers `build · search · list · show · where`;
  `index.ts` starts the watcher on load and uses a PID lock so **one** watcher exists however many
  sessions open. Where it looks is configuration (`config.json`: `sources`, `intervalSeconds`); this
  public repository ships `~/.config/opencode/skills`, and a private overlay replaces it — the
  project-generator copy lists the taulukko and core-brain trees, so nothing has to reach the home for
  it to work. Per-agent permission is **not** implemented yet. **Proof:** `where` printed the three
  folders as read; `build` indexed 75 skills (66 from taulukko, 7 from core-brain, 2 from the mirror);
  `search "text to speech audio"` returned `unailize` first and `search "agent desktop gui"` returned
  `agent-desktop` with its full description; `watch.mjs` ran, logged `75 skills · index rebuilt` and
  removed its lock on exit.

- **`skill-usage` — the diary of which skills are really used (2026-12-12).** An OpenCode V2 plugin
  that records one line per `skill` call (`at`, `session`, `skill`) and the first day each skill was
  seen, plus `report.mjs`, which lists uses, last use and the never used. Written here instead of
  installed from GitHub: every ready-made tool was refused for supply-chain risk, and the ones tried
  gave false numbers — «installed on» was the `SKILL.md` mtime (rewritten by the sync: a skill used
  yesterday showed the sync date) and usage was reconstructed from `opencode.db`, which does not hold
  every call. Config: `plugins/skill-usage/config.json` → `{"enabled": false}` turns it off; **on by
  default** (USER's suggestion). Installed by `install.sh` like its siblings — `copy_tree(source,
  target)` copies the whole `global/opencode/` tree, so no installer change was needed (verified in
  `scripts/install_global.py:294`). Its data lives in `~/.local/state/opencode/` and is backed up
  beside the memory database by the taulukko installer (`backup_skill_usage`). **Proof:** loading one
  skill by hand wrote `{"at":"2026-12-12T06:42:04.645Z","session":"ses_de243365…","skill":"safe-shell"}`
  and created `skill-first-seen.json` with the 75 installed skills.

> **Agents:** the changes that alter how you must work — new tools, new rules, paradigm changes — are
> also collected in `global/opencode/changelogs.d/core-brain.changelog-feed.json`, which the `changelog` plugin
> delivers to every session (only the entries it has not seen yet). This file stays the full
> history; that one stays short and instructive on purpose.

### Added — 2026-12-03 (core-brain — the memory layer can be watched: an opt-in injection log)

- **The automatic block was invisible.** There was no way to answer "what did this session receive, and
  what did it not receive?" — the only trace was one debug line with the character count.
- **`injectionLog`** (boolean, default `false`) in `config.json`. `CORE_BRAIN_INJECTION_LOG` overrides
  the file for one run, because an install rewrites `config.json` from the model — the environment is
  the only switch that survives a reinstall.
- **Resolved on every call**, never at init (`Engine.injectionLog()` in `types.ts`, `readInjectionLog` in
  `store.ts`), so flipping the switch takes effect without restarting anything.
- **`logInjection`** (`index.ts`) appends to `<data root>/logs/injection.log`, beside `timing.log`: one
  header per injection (`session`, `agent`, `hook`, `memories=N`, optional `note`) and one line per
  memory (`position`, `scope=global|agent`, `kind` from `meta.type`, `id`, `score`, 120-character preview).
- **The silence is recorded too** — `not-opted-in`, `memoriesPerContext=0`, `recall-failed`,
  `unchanged`, `agent-unknown` — so a session that received nothing is as visible as one that received
  a full block.
- **`collectBlock` returns records, not bare texts**, so scope and kind reach the log without a second
  read of the store.
- **Evidence:** `test/injection-log.selftest.mjs` (IJ1..IJ5) wired into `check.sh` as Suite C2 —
  **5/5 PASS, exit 0**; the pre-existing automatic layer (`test/hooks.selftest.mjs`) unchanged at
  **17 PASS + 1 SKIP (A4, declared UNKNOWN)**.
- **Known gap, named:** the plugin has no `tools/crapper` target, so this change carries no CRAP or
  coverage number.

### Changed — 2026-12-01 (core-brain — episodes and dreams move into `memory.db`)

- **The store is no longer half file, half database.** Only the *memories* had been migrated; the
  episodic diary and the dream records stayed in `episodes.json` / `dreams.json`, written on every
  episode and on every pass (measured: `episodes.json` written at 17:37, `dreams.json` at 05:17, both
  while `memory.db` was already the live memory store).
- **Two tables added to the schema** (`engine/persistence.ts`): `episodes` (id, namespace, agent, at,
  summary, session_id, channel, tags, engram_ids, dreamed_at, created_at) and `dream_links`
  (dream_id, namespace, kind, ref). The second one exists because the `dreams` table only stored
  **counts** — the id lists lived nowhere else, which is exactly why the JSON file was still needed.
- **One door for reads and writes**: `readEpisodesFor` / `writeEpisodesFor` / `readDreamsFor` /
  `writeDreamsFor` in `store.ts` choose the database when `sqliteEnabled()` and fall back to the file
  otherwise, so `CORE_BRAIN_STORE=json` remains a working escape hatch.
- **`scripts/migrate-episodes-dreams.mjs`** — one-shot, idempotent (`INSERT OR IGNORE`), `--dry-run`,
  and it never deletes or rewrites a JSON file (they stay as the rollback snapshot). Measured on the
  live store: **219 episodes, 20 dreams, 294 links**, all matching the files.
- **Evidence:** `bash check.sh` → **exit 0** (matrix 13/13, hooks 19/19 + 1 SKIP A4, timeline 8/8 +
  1 SKIP TL6, plus dedupe, history, profile, dream, insertions). The timeline suite (TL3) covers the
  import: fields intact, second run changes nothing.
- **Upgrade step for an existing install** (once, after installing): `node scripts/migrate-episodes-dreams.mjs`.

### Added — 2026-12-01 (context-inject — "what changed", pushed into the sessions)

- **`AGENT_CHANGELOG.md`**: a short, agent-facing log carrying only the changes that alter how work
  is done — new tools, new rules, paradigm changes. The first line carries the version
  (`<!-- version: … -->`).
- **Pushed, not offered.** On every prompt the plugin reads the version and, when the session has not
  been served it yet, delivers the body **once** as a synthetic message (`[agent-changelog] v…`) and
  records the stamp in `~/.local/state/opencode/context-inject/changelog.json`. A service one has to
  consult does not help whoever no longer knows it should be consulted: a session carrying the old
  instruction never asks.
- **Why — and it took three sessions to measure (2026-11-30):** BB, Adelie and "sglang tests" concluded
  that `core_memory` had disappeared and stopped writing — not because anything failed, but because
  the instruction they were given at birth said the tool lived inside `execute`. Each one needed a
  message from me explaining what had changed. That is no longer needed.
- **Cost:** one small file read per prompt; the delivery itself happens only when the version changes.
- **Evidence:** the plugin's `bash check.sh` → **rc=0** (import smoke + `tsc` OK).

### Changed — 2026-11-29 (core-brain — `core_memory` becomes a first-class tool)

- **`core_memory` no longer lives inside `execute`.** Its registration gained `options: { codemode: false }`,
  so the model calls the tool **directly**, like `read` or `bash`, without writing JavaScript.
- **Why.** In Code Mode the model had to write the program that calls the tool, and a wrong assumption
  about the answer threw everything away: **measured on 2026-11-29** — 15 scheduled dream passes ran
  with `errors=0` and **not one memory was written**. The model tested `typeof r === "object"` on a
  JSON **string** and discarded the episodes as `UNEXPECTED`. The call worked; the answer was refused.
- **Cost, measured and accepted:** the tool now carries its schema in **every request** (~400 tokens;
  public measurement over 42 tools: 12,327 tokens in Code Mode against 29,372 first-class). Accepted
  by the USER on 2026-11-29 — determinism is worth more than the cost, and small models hit more often
  with native calls (2/5 vs 5/5 on a Qwen3-4B).
- **`CORE_BRAIN_HOWTO.md` updated:** it no longer says "only inside `execute`"; the tool is called
  directly and `tools.core_memory` no longer exists.
- **Two stale tests repaired** (red before this change, aligned with what the code already did): `S1`
  in `test/hooks.selftest.mjs` still measured **600** characters when the ceiling is **650**; and
  `test/dream.selftest.mjs` wrote the daily-limit config **without `dreams: true`**, so it hit the
  master switch instead of the limit.
- **Evidence:** `bash check.sh` → **exit 0** (matrix 13/13, hooks 19/19 + 1 SKIP A4, timeline 8/8 +
  1 SKIP TL6, plus dedupe, history, profile, dream, insertions).

### Added — 2026-11-28 (crontab — a scheduler session does not outlive its own pass)

- **The sessions the `crontab` creates are now deleted as soon as the pass ends**, with or without an
  error. Before, they stayed in the USER's list until retention (7 days in taulukko, off by default in
  core-brain) — and the 27/11 and 28/11 ones piled up without anyone reading them.
- **The error is logged before the deletion.** Every pass writes **one line** to
  `~/.local/state/opencode/crontab/sessions.log`: instant, title, id, duration, `outcome`, error count,
  `deleted=yes|no` and the first error (or the session's last sentence). The transcript disappears;
  the log is the copy that remains.
- **Always on, in the plugin** — the community default, with no switch in `config.json` and nothing
  install-specific. `sessionRetentionDays` stays as the safety net for a session that never settles.
- **"Finished" rule:** `time.idle` present, no later `time.busy`, and at least **30 min** since that
  idle. This is **not a limit on the pass**: while the agent works, `time.busy` keeps moving ahead of
  `time.idle`, so a session running five minutes or five hours is never a candidate. The window only
  starts counting when the last turn ends — and gives a pass room to pause between turns (a background
  synthesis, a slow tool) without being cut.
- **It never touches** a session whose title is not in `schedulerPrefixes` (the USER's own), nor one
  that is still running.
- **Evidence:** `node test/schedule.selftest.mjs` → **31/31** (6 new cases: no idle = running, later
  busy = running, the grace window, finished, only the scheduler's own, log line carrying the error).

### Fixed — 2026-11-27 (crontab — the scheduled dream had no identity)

- **The session created by the scheduler was born without `agent`, and `core-brain` refused every
  operation** (`core-brain could not resolve the running agent for this session`). The model answered
  and the messages went out as ORACLE, but the **session record** did not carry the agent — and the
  record is what `resolveSessionAgent` reads. Measured result: the 06:55 dream ran for 8 minutes, read
  no episode, wrote no memory, and the 17 episodes stayed waiting.
- **Fix:** the schedule gains **`agent`**, sent in the body of `POST /api/session`. Proven against the
  running service: a session created with `agent: "ORACLE"` returns `agent: ORACLE` on `GET`;
  `DELETE` answers 204.
- **Evidence:** `node test/schedule.selftest.mjs` → **25/25** (3 new cases: `agent` read and trimmed,
  a blank `agent` dropped, absence leaving no key).

### Added — 2026-11-25 (crontab v3 — the dream sessions stop accumulating)

- **`minIdleHours` per schedule.** A pass that would fire before the minimum rest **creates no
  session**: it records the attempt and writes `skipped` to the log. Reason: until then the scheduler
  opened one session per hour, and those below the threshold only answered "too early" — up to 24
  noise sessions a day in the USER's list. The attempt is kept in `state.json`, so the re-evaluation
  happens on the next interval, not on every tick.
- **`sessionRetentionDays` at the top.** The **scheduler's own** sessions (titles matching
  `schedulerPrefixes`) older than N days are deleted through `DELETE /api/session/{id}`, swept at most
  once an hour. Absent or `0` = **never delete** (the transcript is the record of what the pass
  judged). A USER session is never touched, however old it is.
- **The deletion contract measured, not assumed** (2026-11-25): `DELETE /api/session/{id}` → **204**
  and the following `GET` → **404**; the legacy `DELETE /session/{id}` → **405** and is never used.
- **Evidence:** `node test/schedule.selftest.mjs` → **22/22** (5 new cases: `minIdleHours` read, a
  negative value dropped, absence leaving no gate, retention read with `0` by default, and the
  election that only catches the scheduler's own sessions and only outside the window).

## [1.2.0] — 2026-11-22

**File version 1.2.0** — the single number is [`global/opencode/plugins/core-brain/VERSION`](global/opencode/plugins/core-brain/VERSION),
installed as `~/.config/opencode/plugins/core-brain/VERSION`. Anything below 1.2 must follow
[UPDATE.md](UPDATE.md) before it is used (the JSON store became `memory.db`).

### Changed — 2026-11-22 (the synthesis floor is 0.90 for everyone)

- **`synthesisMinCosine` is 0.90 by default — the community default, not a local override** (USER,
  2026-11-22): the same fact written in Portuguese and in English lands near 0.90, so a 0.95 floor
  left every PT/EN twin apart. Measured on the live base with a 48 h window: 0 pairs at 0.95, **9
  genuine duplicate groups at 0.90** (one of them with three memories). The constant, the shipped
  config, the skill, the diagram and the README now say 0.90; `synthesisWindowHours` stays 48, and
  only **one side** of a pair has to be inside the window.

### Fixed — 2026-11-22 (a union inherits the sum of its sources' scores)

- **`dream-store` sets the dream's score to the SUM of its sources'** (USER, 2026-11-22) instead of
  the newborn 10: uniting two memories of 9 used to produce one of 10 and lose 8 points of strength,
  and the sources were retired in the same write. With no source (or none found in the namespace) the
  dream still starts at `MEMORY_START_SCORE`. Proved by `test/dream-score.selftest.mjs`: two sources
  of 10 give a union of 20, the sources are retired, the dream is `real = 0`, and a dream without
  sources starts at 10 (5/5 checks).

### Changed — 2026-11-22 (the memory ceiling is one config key, 650 by default)

- **`memoryMaxChars`** (USER, 2026-11-22) replaces the two hard-coded numbers: `store`, the dream
  pass, `dream-store` and the merge verdict all read it from `config.json`, default **650**, and
  every refusal names the number AND the key. The dream's prompt carries it as `{{max}}`, so a union
  is written inside the ceiling instead of being refused afterwards; the worker checks it before
  writing and the store checks again. The tool description the agent reads now says the ceiling
  exists and follows the config.
- **485 memories above the ceiling were retired** (USER, 2026-11-22): 1727 active became 1242 —
  385 of them `origin: "prompt"` (dispatch briefs stored as memories) and 100 with no origin. Nothing
  was cut or deleted: they carry `retired_at` and keep their text.
- **Only living memories are elected for a dream** (USER, 2026-11-22), proved after the retirement:
  the chosen group has 2 memories, **0 retired and 0 above 650**, and the pair is now the global
  Tico & Teco duplicate at 0.968 instead of a brief. `store` with 700 characters is refused with
  «the limit is 650 ('memoryMaxChars' in the config)».

### Changed — 2026-11-22 (one session, one group: the band decides, not a count)

- **The synthesis band is now 0.95–0.97, and the night dreams ONE group — the highest cosine**
  (USER, 2026-11-22). Below 0.95 the texts only share a style, and uniting them invents facts; the
  old cap of ten pairs was a number nobody asked for. Measured on the live base: 42 groups fall
  inside the band today, and the store hands the night exactly one — the pair at 0.9694.
  `--limit N` stays as a deliberate pen (ceiling 50), never as the rule.
- **The synthesis opens ONE session for the night** (USER, 2026-11-22): every group goes into a
  single prompt (`{{count}}` and `{{groups}}` — each group numbered, each memory inside it) and the
  single answer comes back as numbered blocks (`## 1`, `## 2`, …), one union per group. Ten groups
  used to mean ten sessions at 20 minutes; now it is one session with a 30-minute deadline.
  `parseUnions` reads the blocks (tolerating `### n` and `**n**`); a group whose block is missing,
  over 550 characters or refused by the store is **ignored** and the night goes on; a session that
  does not answer leaves every group intact in one log line. An edited `prompts/dream-a.txt` is only
  honoured when it carries `{{groups}}`.
- **The prompt itself shrank the memory instead of narrating it**: the output is a plain present-tense
  statement — no dates, people, project names, session references or paths, no invented explanation —
  never longer than the smallest memory of its group, with the technical names that ARE the fact kept
  (commands, flags, error codes). Proved by `skills/dream/test/night.selftest.mjs`: every group enters
  the prompt, one union per group is read, a missing block stays `null`, and the three marker shapes
  the model writes are all accepted (8/8 checks). The dry-run against the live base lists 8 groups and
  says «uma sessão para a noite».

### Added — 2026-11-22 (the `dreams` switch: experimental, off by default)

- **The dream's model is blank in the community default** (USER, 2026-11-22): `dream.model` ships as
  `{}` and a blank (or half-filled) entry means **the OpenCode default** — the session is created
  without a model and inherits the default agent's, which is what an install that configures nothing
  should get. `dream-synthesize.mts` reads it as `null` and logs «modelo do sonho: padrão do
  OpenCode». Measured: the core-brain tree's dry-run prints exactly that, and the taulukko install,
  which fills `providerID`/`id`, prints `deepseek/deepseek-flash#low`.
- **`dreams` in `config.json` is the master switch** (USER, 2026-11-22): off **unless it is literally
  `true`**, because consolidation is experimental and spends tokens (a night can open ten sessions,
  and every pass ages the whole base by one point). With it off the `dream` op is refused whole —
  episodes keep waiting, nothing is marked — and the listing reports `dreamsEnabled: false`;
  `dream.sh now` and `dream.sh synthesize` exit 3 with the reason, and `help`/`status` show the
  switch. The community default here is `false`; the taulukko install overrides it to `true`.
- **`test/dreams-switch.selftest.mjs`** pins both sides: without the key nothing dreams, the listing
  stays honest, the write is refused and changes nothing, both script commands exit 3; with
  `"dreams": true` the same database dreams and marks the episodes (10/10 checks).
- The four selftests that dream now declare `dreams: true` in their fixture config.

### Fixed — 2026-11-21 (a memory retired twice no longer vanishes from the history)

- **`engine/persistence.ts` — `archiveRetiredMemories` uses `INSERT OR REPLACE`** (USER, 2026-11-21):
  the history is a copy of `memories` (its 11 columns, plus `archived_at`). A memory retired,
  restored and retired again found its old row still there, the `INSERT OR IGNORE` dropped the new
  retirement, and the row was then deleted from `memories` — data gone with no trace. Now the newest
  state wins and the row survives. Proved on a fixture: all 10 compared columns arrive identical,
  `archived_at` is added, and a second retirement of the same id keeps the new text with one row per
  memory (7/7 checks).

### Changed — 2026-11-21 (the night's pairs are the ten most similar, and the night never asks)

- **A memory is dreamed only once per night** (USER, 2026-11-21): two chosen pairs that share a
  memory are merged into **one group**, and the prompt receives every memory of the group
  (`{{memories}}`, one numbered block each). The first dream would otherwise absorb that memory and
  the second would dream about something already gone. On live data ten pairs became eight dreams,
  two of them with three memories. Proved on a fixture: a shared memory yields one group of three
  plus the untouched pair, each id once.
- **`admin synthesis-pairs` selects by cosine, not by score bands** (USER, 2026-11-21): every memory
  proposes its nearest neighbour inside the 0.50–0.97 band, the candidates are ordered by cosine
  (highest first) and the night takes the **ten closest to the 0.97 ceiling** — a 0.95 and two 0.96
  pairs enter ahead of a 0.80 pair whatever their scores. **A tie is settled at random.** The old
  walk over score bands (10% of the highest score) is gone. Proved on a fixture with crafted vectors:
  pairs come out `0.9659 > 0.9511 > 0.7071`, a low-score strong pair beats a 5000-score weak one, and
  two equal cosines split 40 draws between them (5/5 checks).
- **`skills/dream/SKILL.md`**: the rule above is written in §7, and §1 and the Rules now state that
  the pass **never asks the USER anything** — it runs at night with nobody to answer, so the written
  rules decide (how many episodes, which pairs, what becomes a memory) and the report carries what
  was left out; a question would stall the night.

### Changed — 2026-11-21 (a dream is told to the sessions used last, not to all)

- **`scripts/dream-synthesize.mts`**: PROMPT B no longer goes to every session the service lists —
  it goes to the **10 most recently used TOP-LEVEL sessions** (USER, 2026-11-21), ordered by the
  listing's `time.updated`. Subagent sessions (a `parentID`) are left out — they would eat the slots
  and their agent does not need the news. The sessions the dream machinery creates (title `dream-…`)
  are left out too: a night of 10 pairs would otherwise fill every slot with its own sessions. The
  choice is a pure function (`selectTellTargets`) and `main()` now runs only when the script is
  executed directly, so the selection can be checked on its own.
- **The worker's answer timeout went from 3 to 20 minutes** (`ANSWER_TIMEOUT_MS`, overridable by
  `DREAM_ANSWER_TIMEOUT_MS`): measured on a busy local engine (7 requests queued, ~350k pending
  tokens, 38 tok/s), 3 minutes ended every pair as «ignored». Ten pairs at 20 minutes is roughly one
  night's sleep after the 4 h of rest (USER, 2026-11-21).
- **`dream.sh synthesize` is the only way to run the second half** (USER, 2026-11-21): it launches
  the worker detached (`nohup`), writes `<data root>/logs/dream-synthesize.log`, and refuses a
  second run while one is alive. A foreground command would be cut at 5 minutes by the anti-loop
  guard, and a night may take ~200 minutes; the skill points only at this command.
- **The dream's model is a layered setting** (USER, 2026-11-21): `dream.model` in
  `plugins/core-brain/config.json` — the same file the taulukko layer already overrides. The
  community default points at the local engine (`SGLang/qwen3.8-27b-nvfp4#low`); the taulukko install
  overrides it with `deepseek/deepseek-flash#low`. `dream-synthesize.mts` reads the key from its own
  tree (`../../plugins/core-brain/config.json`) and passes the model on session creation; without the
  key the session keeps the default agent's model. Measured: a session created with
  `{providerID:"deepseek", id:"deepseek-flash", variant:"low"}` reads back exactly that model.
- **The answer reading and the abandonment are fixed** (USER, 2026-11-21): the V2 API carries the
  assistant text in `content` text parts, and the old code only looked at `text`/`parts` — so every
  pair ended as «no answer within …» even when the session answered. The extraction now accepts all
  three shapes (`answerText`). An abandoned pair **interrupts its session** before moving on —
  orphan sessions were holding the engine and queuing every later pair behind them (4 orphans, 24–84
  min, were measured). Every HTTP call has a 15 s limit, so a hung request cannot freeze the
  deadline. `dream.sh synthesize` matches only the node worker (`node .*dream-synthesize\.mts`),
  never a shell that merely mentions the name.

### Added — 2026-11-20 (the dream's second half: synthesis in the band)

- **`admin synthesis-pairs`** names the pairs one night should dream about, without writing anything:
  the band is **0.50 – 0.97**, the walk starts at the highest score and descends in **bands of 10%**
  (5000 → 4500-5000 → 4000-4500 …), each memory offers its **nearest neighbour**, the second leg may
  carry a low score, and a night takes at most **10** (USER, 2026-11-20).
- **`admin dream-store`** lands one dream: writes the text into the namespace the pair belongs to
  (a system write no agent could make on its behalf), marks it **`real = false`** with
  `meta.dreamedFrom`, caps it at **550 characters**, and retires the sources in the same write.
- **`scripts/dream-synthesize.mts`** is the worker: takes the pairs, opens a NEW session with
  **PROMPT A**, waits for the assistant's text, lands it. **If the session does not answer or errors,
  the pair is IGNORED — nothing is removed** — and it moves to the next dream. Prompts are read from
  `<data root>/prompts/dream-a.txt` when present, falling back to the built-in text.
- **The score lifecycle is in place**: born at **10**, `−1` for the whole table **at the END of the
  night** (so a night that fails changes nothing), everything at **≤ 0** retired, then archived.
- **`dreams.similar`** keeps the ids of every memory the night compared — a memory may have more than
  one neighbour, so it is a list (USER, 2026-11-20).
- **The dreamed memory carries its own confession** in the first words, before the story:
  «Esta memória não aconteceu de verdade, foi um sonho:» — the agent reading it knows at once that it
  did not happen. The 550-character cap applies to the story; the marker goes on top.
- **PROMPT B**: when the night ends, the worker tells every open session what was dreamed, with the
  line `Você dormiu e sonhou com isto: …` (a session that refuses the prompt is skipped — telling is a
  courtesy, never a failure of the night).
- **Prompts are files the USER owns**: `<data root>/prompts/dream-a.txt` and `dream-b.txt` win over the
  copies shipped with the skill, which win over the built-in text. The skill now runs
  `scripts/dream-synthesize.mts` after the dream.

### Changed — 2026-11-20 (`retrievals` becomes `score`)

- **The counter is `score`** — in the database column, in the records, in the recall hits and in the
  status totals (USER, 2026-11-20). One name for one idea; the old one described only half of it (a
  recall was the only thing that moved the number, and from now on a dream moves it too).
- **The rename migrates itself**: `ensureScoreColumn` renames the column on the first open of a
  database created before this build, so code and data travel together and an install never leaves
  the plugin reading a column that no longer exists.
- **Old JSON still reads**: a record written with `retrievals` is read as `score` (the value means the
  same), so the JSON fallback keeps working on a half-migrated root.
- **The baseline was raised on the live store**: `scripts/migrate-score-baseline.mjs` added **+10** to
  all 2 185 memories (min 0 → 10), because the coming design starts every memory at 10. The nightly
  `−1`, the "born at 10" rule and the retire-at-zero are **not implemented yet** (todo 6.1.4).

### Added — 2026-11-20 (`memories_history`: retired rows leave the live table)

- **`memories_history`** (SQLite): every record with `retired_at` moves there when the dream closes —
  same columns plus `archived_at` — and its FTS entry and vector go with it, because a retired memory
  is never recalled again. `memories` is what an agent reads on every call; the history is the USER's
  audit trail, to delete whenever he likes (USER, 2026-11-20).
- **`admin archive`** moves the retired rows on demand and **`admin history`** reports how many the
  history holds; the dream reports `archived` in its closing line and in its result.
- **Fixed a real defect the new suite exposed**: `activeNamespaces()` walked the directories, so a
  SQLite-only store — no JSON beside it — saw only `global` and every per-agent pass found nothing.
  The database now answers first (`namespacesInDb`) and the directories are the fallback.

### Changed — 2026-11-20 (the skill is `dream`, not `sleep`)

- **`global/opencode/skills/dream/`** (was `skills/sleep/`): the pass does not sleep — it dreams
  (USER, 2026-11-20). The folder, the `SKILL.md` frontmatter (`name: dream`), the script
  (`scripts/dream.sh`) and every reference inside them carry the new name.
- **The schedule entry renamed with it**: `plugins/crontab/config.json` now has the schedule `dream`
  (title `dream-{timestamp}`) and `schedulerPrefixes` starts with `dream-`; the prompt loads the
  skill `dream`. The installed home keeps the old names until the next install — and until then the
  script reports "no 'dream' entry in the crontab config", which is the honest state.
- `DEVELOPERS.md` keeps the word "sleep-time agent" where it quotes the reference paper; the
  product's own name is `dream`.

### Added — 2026-11-20 (the dream's review queue: `dreams` + `dream_memories`)

- **`dream_memories`** (SQLite table, JSON fallback `dream-memories.json`): every pair the dream
  joined is a **row** — both original texts, the cosine, the namespace and `status: "pending"`. The
  machine keeps the richest text and sums the score; it never rewrites a memory on its own judgement.
- **`dreams`** (SQLite table): one row per pass — `started_at`, `finished_at`, `status`
  (`running`/`done`; a row left `running` IS the crash report), episodes, created, reinforced,
  merged, pending — so the USER can analyse the dreams.
- **`admin` actions `dreams`, `dream-memories`, `dream-memory`**: list the passes, list the pairs
  waiting for a verdict, and settle one (the merged text ≤ 600 characters, or `{ skipped: true }`).
- **`scripts/sleep.sh` grows ONE job and loses another** (USER, 2026-11-20): the dream was the only
  call it made, and `wake_agent` is the one home for it. There is **no `inspect` command**: the review
  of the joined pairs belongs to the dream itself — the agent reads `dream_memories` and settles each
  row before it closes, the way the skill describes. A separate verb would turn one pass into two.
- **The rule that no merge crosses a namespace** (USER, 2026-11-20) is pinned by
  `test/dedupe-namespaces.selftest.mjs`: one agent's pair → that agent's memory; two globals → one
  global; a global beside an agent copy → **not** duplication, both stay (identical text included).

### Fixed — 2026-11-20 (the sleep script ships INSIDE the skill)

- **`global/opencode/skills/sleep/scripts/sleep.sh`**: the dream script moved into the skill's own
  folder. The `SKILL.md` ships as `scripts/sleep.sh help` — a path relative to the skill — and the
  installer only carries the skill folder into `~/.config/opencode/skills/sleep/`, so a copy under
  the repo's `scripts/` never reached the home and the help could not be resolved there (USER,
  2026-11-20). The script has no path dependency of its own: it derives nothing from its location and
  reads only `$HOME`-based paths, so moving it changes nothing but reachability.
- **No pointer is left behind** (USER, 2026-11-20): `scripts/sleep.sh` and `scripts/sleep-now.sh`
  are GONE. A caller names the script where it lives —
  `global/opencode/skills/sleep/scripts/sleep.sh` — instead of a forwarding file nobody knows to
  maintain.

### Added — 2026-11-20 (memories that say the same thing, and the multilingual default)

- **Semantic twin in the dream**: while it writes a memory, the pass looks among the memories that
  already exist and, above `SEMANTIC_DEDUPE_MIN_COSINE` (0.92), JOINS the two into ONE — the
  richest text kept, the score summed, the new record retired with `meta.absorbedInto` (USER,
  2026-11-20). Below the threshold they are merely related and both stay.
- **`admin dedupe` gained the same rule** (`mode: text|semantic|both`, default both; `minCosine`
  per call; dry-run unchanged), with `kind` and `cosine` on every group as evidence.
- **Fixed a latent loss in `dream`**: `allRecords` was read before the `store` calls and written
  after them, so an exact-twin reinforcement in the same pass **overwrote the memories just
  created**. The order is now reinforce → write → create → join.
- **`DEFAULT_EMBED_PROFILE = "multilingual-minilm"`** (USER, 2026-11-20): the corpus is Portuguese
  and the English default was reading it as foreign text; `bge-small-en` stays selectable, and the
  profile suite now pins the multilingual default instead of the old one.

### Added — 2026-11-19 (the insertion record: two lines per case, JSONL)

- **`memory-insertions.ts` and `logs/insertions.jsonl`**: every future interruption is **one case made of two lines** in
  the same append-only file, joined by the same `id` — `kind: "initialization"` (session, agent,
  `prompt` ≤ 600 or null, `tools` as `[{type, times}]` with repetitions not counted) and
  `kind: "finalization"` (the memories the agent wrote, with text). Two lines, not one: a single line
  written at the end could only describe the cases that produced a memory, and **the case that
  produced nothing is the one worth studying**. The names are `initialization`/`finalization` (USER,
  2026-11-19) — they say when the line happens, not what the feature is called.
- JSONL on purpose: appended with `O_APPEND`, never rewritten — several copies write, a truncated
  file loses a line and not the history, and each line is a portable test case.
- **Nothing writes it yet**: the counter and the gate land with the interruption itself (1.3.3.2). What is
  proven today is the FORMAT.
- Evidence: `test/memory-insertions.selftest.mjs` (11/11) — three lines for two cases, joined by id, the complete
  case carrying the memories, and a case with no answer still readable with a null prompt. Suite:
  `matrix 13/13 + probes + hooks (18/18) + timeline + dedupe + profile + dream + insertions (11/11)`.

### Added — 2026-11-19 (the quality gate exists, and says yes to everything for now)

- **`store.memoryIsAcceptable(text)`**: the door a memory-quality verdict will come through. It is a
  **placeholder that always returns `true`** (USER, 2026-11-19), placed after the 600-character rule
  and before anything is written: a `false` refuses the store with a reason — never truncates, never
  stores a maybe. Laya plugs in there later, deciding from the insertion record (`prompt` + `tools` +
  `written`).
- Evidence: the whole suite stays green with the gate in place —
  `matrix 13/13 + probes + hooks (18/18) + timeline + dedupe + profile + dream`.

### Added — 2026-11-19 (a memory is a rule, not a page: 600 characters)

- **`store` refuses a memory longer than 600 characters**, and the refusal names the limit and how
  much has to go: «'text' has 700 characters, the limit is 600 — summarise it and send again (cut at
  least 100)». Refusal, never truncation: cutting silently keeps the first half of a thought and
  loses the half that mattered. `600` exactly is accepted (USER, 2026-11-19).
- Evidence: `test/hooks.selftest.mjs` **S1** — 700 refused with both numbers in the message, 600
  accepted. Full suite: `matrix 13/13 + probes + hooks (18/18) + timeline + dedupe + profile + dream`.
- Known gap, named not hidden: memories written by `dream` go through another path and are **not**
  covered by the cap yet.

### Changed — 2026-11-19 (the block follows the conversation)

- **The marker stopped meaning «skip» and started meaning «replace».** A1 injected the block once
  per session and never again: the subject could change for hours and the same five memories stayed in
  the system context. Now `injectBlock` replaces the marked part in place (identical content is still
  a no-op), and `collectBlock` receives the last USER prompt as the `query` of both halves — so the
  block is searched by what the conversation is about. The first block of a session is still chosen by
  strength, because at that moment there is no prompt, no history and no speech to search by.
- Evidence: `test/hooks.selftest.mjs` **A1.i** — six records, a first block chosen by strength, a
  prompt about one of them, and the same `system` array now carries a **different** block in the same
  single part (no duplicate). Full suite:
  `matrix 13/13 + probes + hooks (17/17) + timeline + dedupe + profile + dream`.

### Added — 2026-11-19 (how many memories the block carries is ONE global setting)

- **`memoriesPerContext`: the block size became configuration, not a literal, and it is global.**
  The A1 `context` hook and the A3 `compaction` carry hard-coded `5`; now `config.json` accepts
  `memoriesPerContext` — one value for every agent (USER: «deixa só uma configuração global de quantas
  memórias do agente vai ser colocado na sessão»). Default `5`; `0` means «no block»; an invalid value
  falls back to `5`. Per-agent override was considered and **rejected**: an agent without a
  configuration needs no second place to look.
- **The value is PER HALF (USER, 2026-11-19).** The block is two lists: up to
  `memoriesPerContext` **global** records (the most voted) **plus** up to the same number from the
  **agent's own** space — so the default block holds up to 5 + 5 = 10. Cross-agent spaces are no
  longer read for the automatic block. There is no query at session start (no prompt, no history, no
  speech), so the halves are ordered by strength — votes, then retrievals, then recency — and the
  subject-based choice belongs to the in-session refresh.
- Evidence: `test/hooks.selftest.mjs` **A1.g** (an engine built with `memoriesPerContext: 2` reports
  `2`; absent reports `5`) and **A1.h** (one global record + one own record → a block of exactly two,
  carrying both). Full suite:
  `matrix 13/13 + probes + hooks (16/16) + timeline + dedupe + profile + dream`.
- Both config models carry the key (`core-brain` template and the taulukko merge), so an install no
  longer drops it.

### Fixed — 2026-11-19 (the automatic injection no longer counts itself)

- **The context injection incremented the ranking it is ranked by.** A query-less `recall` orders by
  `feedback.useful` desc, `retrievals` desc, `updatedAt` desc, and the A1 hook read the top five with
  that same call — so every session added one retrieval to the five it had just injected. Measured on
  the live store: the injected records gained **+5** across a handful of reads, and with ~70 300 at
  the top nothing new could ever enter the block. `recallTexts` now passes
  `countRetrievals: false` (INTERNAL, never offered in the tool schema), so a hook read is a read and
  not a use.
- Evidence: `test/hooks.selftest.mjs` **A1.f** (block carries the seeded record; the following
  observation recall returns `retrievals === 1`), plus the whole suite:
  `matrix 13/13 + probes + hooks (14/14) + timeline + dedupe + profile + dream`.
- **Not fixed by this change:** the five records that already hold ~70 300 retrievals still win every
  session. Stopping the inflation does not unfreeze the ranking — that needs a decision on what the
  block should be ordered by (relevance to the current work, recency, or a one-off counter reset).
- **Counter reset applied to the live store (USER, 2026-11-19).** Seven records carried counters
  inflated by the old bug (`~70 368`, `70 367`, `67 087`, `54 801`, `37 906`, `18 464`, `150`); all
  seven were set to `retrievals = 1` with `scripts/reset-retrievals.mjs` (dry-run first, then
  `--apply`), which re-reads the file and proves the invariants: 635 records, same ids, no clones,
  only `retrievals` changed. After the reset the highest counter in the store is **77** and the
  distribution is 2 records ≥ 1 000 → **0**, 14 at 10–99, 602 below 10.

### Fixed — 2026-11-19 (the durable-cue gate also speaks Portuguese)

- **A rule stated in Portuguese stopped being dropped.** The automatic layer's learning gate
  (`prompt` hook A2 and `compaction` hook A3) accepted only English cues (`always`, `never`,
  `prefer`, `remember`, `convention`, `standard`, `rule`, `decided`), so every rule the USER wrote in
  Portuguese was discarded before it reached the store. The Portuguese cues were **added to** the
  English list — never substituted: `nunca`, `jamais`, `sempre`, `prefiro`, `prefere`, `lembra`,
  `lembre`, `regra`, `regras`, `convenção`/`convencao`, `padrão`/`padrao`, `decidi`, `decidimos`,
  `proibido`, `obrigatório`/`obrigatorio`, `a partir de agora`.
- The cue list is now one named array (`DURABLE_CUES`) feeding one regex: adding a cue is one
  entry, nothing else.
- Evidence: `test/hooks.selftest.mjs` **A2.d** (a Portuguese durable statement is learned — it failed
  before the fix with `got 0`) and **A2.e** (ordinary Portuguese chatter learns nothing); A2.a–A2.c
  keep the English behaviour green. Full suite: `matrix 13/13 + probes + hooks + timeline + dedupe +
  profile + dream`.

### Changed — 2026-11-19 (duplicate in the dream = reinforcement)

- **A duplicate is no longer a refusal — it became REINFORCEMENT** (USER: *«it is a bug, anything that
  does not generate a reinforcement of the memory that already exists»* (translated)). In `dream`, when the sentence
  already exists as an active memory, the store **does not create a second copy**: it adds this dream to that
  memory's list, raises `retrievals` and `feedback.useful`, and marks the episode as dreamed. The dream record
  now carries `reinforced[]` in addition to `memories[]`; the log closes with `reinforced=`.
- Real refusals remain: unknown episode, already-dreamed episode and the daily limit.
- Evidence: `test/dream.selftest.mjs` (23 assertions) — a duplicate reinforces, without a second copy, with the
  episode marked; the daily limit still refuses and `force` still passes.

### Added — 2026-11-19 (dreams: the step that reads episodes and writes memories)

- **`dream` operation in the store.** USER's design: one **dream record** per pass, carrying `id`,
  the **dream date**, the **episodes read** and the **memories created**; the memory carries
  `meta.dreams` = list of `{id, at}` (it may have been dreamed several times, and the date stored is the
  **dream**'s, not the episode's); the episode gains **`dreamedAt`** (soft deletion) and is no longer
  proposed. Without a payload, `dream` **lists** the episodes still to dream; with `episodeIds` + `memories`,
  it runs the pass. All-or-nothing: unknown episode, already-dreamed episode or duplicate memory
  **refuse the pass before the first write**.
- **Evidence:** `test/dream.selftest.mjs` — **17/17** (listing only episodes without `dreamedAt`,
  linking in both directions, `meta.dreams` with a date, `dreamedAt` marked, re-dream refused,
  duplicate writes no record and does not mark the episode), and suite H of `check.sh`.

### Added — 2026-11-18 (crontab)

- **`crontab` plugin — scheduled prompts, independent of memory.** USER's request: a plugin
  of its own in the core-brain folder, with a configuration file where each schedule carries
  **prompt + interval**, to test the mechanism without touching dreams or memory. A cycle
  checks what is due, **creates the session** (`POST /api/session`) and **sends the prompt**
  (`POST /api/session/{id}/prompt`); the instant of the last run stays in
  `~/.local/state/opencode/crontab/state.json`. Guards: off by default, one run per
  schedule at a time, interval counted from the last run, `tickSeconds` with a floor of 5.
  - Evidence: `test/schedule.selftest.mjs` **6/6** (the `dueSchedules` rule is pure) and a real trigger
    — session `ses_e10856432ffe…` created, the agent answered (assistant message, ORACLE, model
    SGLang), state written with the instant, session deleted at the end.

### Removed — 2026-11-18 (installer backups)

- **The installer creates no copies at all.** USER's decision: *«I control everything through
  git — first I change it in the git directory, commit and make the copy; the previous ones are all in my
  git, I do not need a backup»* (translated). The block that wrote the previous version (into the core-brain state and, as a
  fallback, beside the file) was removed from `scripts/install_global.py`; `before` remains **only**
  for the in-memory rollback when a write fails halfway.
- **Cleanup executed:** **605** `*.oesc-backup-*` files under `~/.config` removed, later
  verification = **0**. The 19 copies under `~/.local/state/core-brain/backups/` were **not** touched
  (they sit outside the configuration folder; pending decision).
- **Tests adjusted:** `test_install.py` now asserts the **absence** of copies (it used to assert their
  presence) and the codex skill list was updated (`clean-code-mode`). The engine copies under
  `global/codex/adapters/core-brain/` were synchronised with `global/opencode/plugins/core-brain/`
  (`index.ts`, `store.ts`, `types.ts`, `engine/*.ts`) — they were behind today's changes.
- Evidence: `python3 -m unittest discover -s tests -p "test_install.py"` → **20 tests, OK** (1 skip).

### Changed — 2026-11-18 (skill names)

- **`batman-e-robin` → `batman-and-robin` in every live reference.** The repository installed the
  skill under the English name but told agents to load it under the Portuguese one: `agents/DEVELOPER.md` (3 places,
  including the `SKILL LOADED:`), the methodology helper and `agents/ORACLE.md` pointed at
  `batman-e-robin` / `METHODOLOGY_BATMAN_E_ROBIN_HELPERS.md`. Result: the old Portuguese copy
  **survived in the home** and was the only one the agents found. Fixed: helper renamed to
  `METHODOLOGY_BATMAN_AND_ROBIN_HELPERS.md`, the references in `ORACLE.md`, `DEVELOPER.md` and the
  helper itself updated, and the `todo-list` specification that quoted the old path. Verification:
  `grep -rn "BATMAN_E_ROBIN|batman-e-robin" agents helpers plugins skills` → **0 results** (the
  CHANGELOG is historical and is not rewritten).
- **Operational note:** the installer copies but **does not remove** what is already in the home. Two
  leftovers remain for the USER to delete: `~/.config/opencode/skills/batman-e-robin/` and
  `~/.config/opencode/helpers/METHODOLOGY_BATMAN_E_ROBIN_HELPERS.md`.

### Added — 2026-11-18 (model)

- **`core-brain` — per-profile choice of the embeddings model.** USER's request: *«download another model
  without removing the current one and let us fix the index»* (translated). `config.json` accepts `"embedModel"` (data, read at
  startup) and `CORE_BRAIN_EMBED_MODEL` overrides it; the default stays `bge-small-en`, so whoever
  says nothing does not change behaviour. Profiles: `bge-small-en` (384, cls) and `multilingual-minilm`
  (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, 384, mean). An unknown name is **refused** — a
  typo never falls into another space. Both models coexist in the cache; nothing is removed.
- **Fix of the artifact fingerprint (`findOnnxFile`).** The code only knew the HF tree
  (`models--org--name/snapshots/…`), but `transformers.js` writes the flat tree
  (`<org>/<name>/onnx/model.onnx`) — every revision came out `@unavailable`. It now accepts both; the
  real revision read was `…@fp32@185ae63f47e17a7e`.
- **Index rebuilt** with the new model: 18 spaces, **2074 vectors**. The new model loads in
  1.2 s from the cache. Operational warning: until the process serving the memory restarts,
  `recall` answers `STALE_INDEX` (fail-closed) — this is the designed behaviour, not a fault.
- Evidence: `test/embedder-profile.selftest.mjs` (7 assertions, suite G) and the full suite
  `matrix 13/13 + probes + hooks + timeline + dedup + dedupe + profile`.

### Added — 2026-11-18

- **`core-brain` — `dedupe` action in `admin-cli`.** USER's request: *«scan the memory looking for
  identical memories and, if it finds any, remove one and reinforce the other»* (translated). Inside each space, the
  **active** records with the same **normalized text** (trim, collapsed spaces, lower case) form a
  group: the most retrieved survives (then the most recent), which **adds up** the others' `retrievals`
  and `feedback` counters; the copies become **retired** with `meta.absorbedInto` — the
  text is not deleted. **Dry-run by default**: it only writes with `--apply`. Idempotent by construction
  (a retired record is never a candidate), so a second pass changes nothing. `--ns` limits it to one
  space. Evidence: `test/dedupe.selftest.mjs` (12 assertions, suite F of `check.sh`) — red before
  (`unknown action 'dedupe'`), green after; `matrix 13/13`, `hooks`, `timeline` and `promote dedup`
  keep passing.

### Fixed — 2026-11-18

- **`core-brain` — `promote` refuses a duplicate finding.** USER's request: *«the original stays, the
  new one cannot be created»* (translated). Before, promoting the same episode with the same text twice wrote
  **two** records with different ids (`store` always does `randomUUID()` + `push`, without comparing);
  `recall` then returned the same sentence twice. Now, if the caller's space already holds an
  **active** record with the same **normalized text** (trim, collapsed spaces, lower case),
  `promote` **throws** and writes nothing — no record, no vector, no `engramIds`. A **retired** record
  does not count: after `forget`, the same text can be promoted again. The error names the existing
  id and the space. Evidence: `test/promote-dedup.selftest.mjs` (TL7, 11 assertions, suite E of
  `check.sh`) — red before (7 failures, 2 records created), green after; `matrix 13/13`, `hooks` and
  `timeline` keep passing.

### Removed — 2026-11-16

- **`@oesc/todo-list` — `add` op removed (v0.4.0).** USER's request: the agents **did not know how to
  use `add`** — they got the `after` wrong, did not know where the item had landed, and only got it right
  when they rewrote the whole list. Now **adding is `write` with the complete list** (read, insert in place,
  return everything). `op: "add"` answers with an `ERROR` that names that way out, and nothing is written.
  It also left the contract (`types.ts`), the list of mutating ops (`changed.ts`) and `TODO_TOOL_HOWTO.md`,
  which is the text injected into the sessions. Measured note: `write` assigns new ids to every item, so
  the agent must re-read (`read`) before `update`/`remove`.
- **`read` already existed** and remains the query mode: it returns the list with id, glyph, generated
  number, depth and the `issues:` notes — this is what lets the agent confirm what it wrote.

### Added — 2026-11-07

- **`@oesc/todo-list` — `todo.changed` event (RPC).** `rpc.ts` defines the contract (`id: todo`, event
  `changed` with `sessionID`) and `registerTodoRpc` registers it; `index.ts` emits after every successful
  mutation. With no listener nothing changes; with no RPC runtime the plugin keeps working (degradation
  tested). **Reason:** a consumer (today, the Orca panel) needs to know *that* something changed, without
  scanning files or guessing sessions.
- **Flow skills brought over from taulukko:** `a-new-brain-storm` and `batman-and-robin` (the latter renamed
  from `batman-e-robin`, so the name matches the flow the ORACLE announces).

### Added — 2026-10-30

- **`@oesc/todo-list` 0.3.0 — an item may run only when everything before it is closed and its own ancestors are running** (USER, 2026-10-30; `global/opencode/plugins/todo-list/`; contract `spec-ordering.md` v0.3.3, pointer `todo-list-spec.md` §13): the `todo` tool validates the **whole resulting list** on every mutating op — `write`, `add`, `update` and `remove` — and refuses the operation **entirely** when an `in_progress` item has any earlier item that is neither `completed`/`cancelled` nor one of its own ancestors in progress. **Legal:** `{1, 1.1}` and `{3, 3.1, 3.1.2}` — one chain walked in order, every ancestor already running. **Illegal:** `{1.1}` while `1` is `pending` (`ERROR: cannot start 1.1: 1 is not in progress.`), and `{3, 3.1, 4.3}` — `4.3` needs `3` and `3.1` closed first. Two sentences, chosen by the blocker's state and singular/plural by its count: `<B> is still in progress.` / `<B1>, <B2> are still in progress.` for a running blocker, `<B> is not in progress.` / `<B1>, <B2> are not in progress.` for a `pending` one. One line per **offender and reason** (running blockers first, blockers nearest-first), then `Nothing was changed.`; a rejection writes nothing — the stored list stays byte-identical (`nextId` unchanged, no partial apply). `pending` no longer means "never blocks": an unstarted item blocks everything after it, which is the point. `read` and `clear` are never validated, so **`clear` always works**; the tool `description` states the law, so the model does not retry blindly. **The `v0.3.2` per-level law was rejected by the USER after live use** — it accepted `{1.1}` under a pending `1`, `{2, 2.2}` with `2.1` skipped, an entirely pending earlier branch, `{3, 4.3}`, `{3, 4.2}` and the level gap `{3, 3.1.2}`; verbatim: *"How can 1.1 be in progress if 1 has not even started?"* (translated) The corollary that at most one item per level runs is now a consequence of the law, not the law. **Breaking behaviour for existing users:** lists are **not migrated** — a stored list holding an `in_progress` item whose ancestors are not themselves in progress is refused on the next mutating op until that state is corrected, while `clear` and any corrective `update` (or `remove`) that yields a legal list are always accepted (no lockout, no schema drift, no new JSON field: the law is recomputed from `items` on every mutating op).
  **Internal:** `order.ts` (`findOrderingViolations`, the per-op `starts` set, `formatOrderingRejection`), `OrderingViolation.reason` in `types.ts`, the guard at the four op sites in `index.ts`, `order.ts` in `files`. **Hidden states and silent normalizations are reported:** `read` prints the list and then `issues: list is in an invalid state — 2 is in progress while 1 is still in progress; mutating ops will refuse until every item before an in-progress item is closed or is one of its in-progress ancestors.` (plus a count of items whose stored text still carries a legacy `1.1)` prefix); `absent` and `empty` are distinguished (`TODO: no list for this session yet.` / `TODO: the list for this session is empty (the file exists and holds no items).`); a duplicate or non-positive `id`, a non-integer `after` and a stripped legacy prefix are each named in `issues:` with the substitution actually performed; the context hook states when the list is unreadable (`TODO: list unreadable (corrupt store) — run the todo tool op "read" for details.`) instead of injecting nothing; and a thrown exception appends that nothing was persisted (`… Nothing was changed …`, writes being atomic tmp+rename). `readList` keeps its `null` semantics, so `tui.tsx` is unchanged — the panel still hides on an unreadable store, declared out of scope because it has no message channel and the tool carries the announcement. **Tests:** T22–T30 in `tests/ordering.test.mjs` cover every row, with the messages matching `spec-ordering.md` §9.2 character for character. **Second law — a closed item may not have an open descendant** (USER, 2026-10-31; contract revision **v0.3.4**, rules A and B of `spec-ordering.md`): the same whole-list validation now also refuses a `completed` or `cancelled` item that still has a `pending` or `in_progress` descendant, on `write`, `add`, `update` and `remove` alike, so closing is **bottom-up** — `1 completed` + `1.1 completed` and `1 completed` + `1.1 cancelled` are legal (`cancelled` counts as closed), while `1 cancelled` + `1.1 pending` and `1 completed` + `1.1 in_progress` are not: `ERROR: cannot close 1: 1.1 is still open.` (plural form `… are still open.`; a deep chain names every open descendant, e.g. `ERROR: cannot close 3: 3.1, 3.1.1, 3.1.2 are still open.`), then `Nothing was changed.` A `remove` that re-parents an open item under an already closed one is refused with the same line (`cannot close` names the state class being refused, not the field the call touched), and every closed ancestor still holding an open descendant gets its own line. Ordering inside one refusal is unchanged: offenders in list order, blockers nearest-first, and for one offender `still in progress.` → `not in progress.` → `still open.` The state is recomputed from `deriveNumbers` on every candidate, so nothing new is stored. **Demanded by the USER from live use**, verbatim: *"How can you cancel 1 if 1.1 is not"* (translated) — the v0.3.3 rules constrained in-progress items only and let the close through.
  **Third law — an item may be `pending` only while every descendant is `pending`** (USER, 2026-10-31; contract revision **v0.3.5**, rule C of `spec-ordering.md`): rule A looks only at `in_progress` items and rule B only at closed ones, so a `pending` item above a closed descendant went through — the exact state the USER reported, verbatim: *"wrong, how can 1 not have started if 1.1 finished"* (translated). The same whole-list validation now refuses it with `ERROR: cannot revert <N> to pending: <B> is already closed.` (plural `… <B1>, <B2> are already closed.`), trailer `Nothing was changed.`, one line per offender and reason, offenders in candidate order and, for one offender, lines ordered `still in progress.` → `not in progress.` → `still open.` → `already closed.` All four mutating ops reach it, each through a different mechanism, and all four are refused whole: `update` by a status revert or a `depth` move, `write` by arriving with the state, `add` by `after:` + `depth` inserting a `pending` item above an existing closed one, `remove` by re-clamping a closed child under a `pending` ancestor; a `read` of such a store announces `issues: list is in an invalid state — 1 is pending while 1.1 is already closed; mutating ops will refuse until every descendant of a pending item is pending too.` Legal and untouched: `1 in_progress` + `1.1 completed` (the bottom-up close) and `1 cancelled` + `1.1 completed` (a finished branch); `1 cancelled` + `1.1 pending` stays rule B's `cannot close 1: 1.1 is still open.` The way out is to start the parent and then close bottom-up, or to remove the closed descendant — `clear` still always works. **Shared law library** (`global/opencode/plugins/todo-list/lib/todo-laws.mts`, generated `lib/todo-laws.mjs` through `lib/build.sh`): the ordering law — `deriveNumbers`, `isClosedStatus`, rules D/B/C, attribution, `nearestFirst` blocker order and the exact rejection text — moved to ONE source. `order.ts` and `format.ts` now re-export from it, so the plugin's public surface is unchanged and its 99 tests stay green. The generated `.mjs` is committed because the Orca `orca-todo` plugin vendors that exact file (no compiler there): one implementation, two hosts. Also fixed on the way: `formatOrderingRejection([])` returned a leading blank line; a legal list now yields `Nothing was changed.` alone. Evidence: `node --test tests/*.test.mjs` 99/99, `./check.sh` → import smoke OK + `tsc (npx): OK`. **Fourth law — order is enforced on close and cancel too** (USER, 2026-10-31; contract revision **v0.3.6**, rule D of `spec-ordering.md`): rules A/B/C only inspected `in_progress` and closed items, so closing or cancelling behind an open item went through — a live list ended with `1.4` closed while `1.3` was still `pending`, `2` and `3` closed while `1` still ran, and `6` closed while `5` was pending. Rule D widens the start rule to every item that is not `pending`: to start **or** close, every earlier item must be closed, the only exception being its own ancestor chain in progress (and a closed ancestor for a closed item). It **subsumes rule A**, whose loop is deleted. New refusals: `ERROR: cannot close <N>: <B> is/are not in progress.` and `ERROR: cannot close <N>: <B> is/are still in progress.` — same trailer, same per-offender grouping (`still in progress.` → `not in progress.` → `still open.` → `already closed.`), `close` for a closed offender and `start` for a running one. `read` announces the state with `issues: list is in an invalid state — 2 is closed while 1 is still in progress; mutating ops will refuse until every item before a started item is closed or is one of its in-progress ancestors.` Rows T52–T60 cover it; T45 and T50 are **retired** because their mechanism (a closed item under a pending ancestor) is now impossible.

### Security — 2026-10-24

- **`core_admin` removed from the MCP tool surface; maintenance moved to `mcp/admin-cli.js`** (security audit run-1, F-01): the MCP server exposed `purge`/`reindex`/`export`/`import`/`compact` to every agent (an MCP server has no caller identity), so any agent could destroy or poison memory. `mcp/server.js` now advertises only the four safe tools (`core_recall`, `core_status`, `core_doctor`, `core_receipt`); `core_admin` is gone from `tools/list` **and** from the dispatch, so a caller that guesses the name gets `Unknown tool` (-32602). Maintenance is `node mcp/admin-cli.js <action> [--ns <label>] [--file <path>] [--force]`, run with `bash` by the operator/ORACLE — a restricted agent cannot reach it, and a bash-capable agent is already fully privileged. The ORACLE learns the command from the context-inject `ADMIN_CLI_HOWTO.md` (per-agent, re-injected after compaction). Tests: `mcp/test/transport.selftest.mjs` updated (four tools + `core_admin` refused); new `mcp/test/admin-cli.selftest.mjs`; `check.sh` green.

### Fixed — 2026-10-24

- **Security: `core_admin` `export`/`import` may only touch files inside the core-brain data root** (security audit run-1, finding F-01; executed PoC): `store.ts` accepted `args.file` verbatim and wrote/read it anywhere the process user could — an absolute path outside the data root, a `..` escape, or a symlink pointing out — and an `export` onto a live `memories.json` / `episodes.json` / `config.json` / `vectors/**` file would overwrite it with the export document and wipe the namespace. Added `assertInsideDataRoot` (realpath of the path or its nearest existing ancestor, then a `relative` check against the real data root) and `isLiveStoreFile` (refuses the store's live files as an export target). Verified with `poc-regression.cjs`: export outside / `..` / symlink refused, import from outside refused, export onto a live store file refused and unchanged; export/import **inside** the root still work. Full `check.sh` stays green (matrix 13/13, hooks 11/11, timeline 8/8). Remaining and NOT closed by this change: `purge` and the admin authorization bypass (`adminOp` does not consult the caller's policy) are separate vectors.

### Changed — 2026-10-23

- **`Build` workflow: the scanner is downloaded with `curl` and `sonar-scanner` runs directly; the SonarQube stack must be up** (USER report, 2026-10-23 — every push since 2026-10-22 failed with `Action failed: Unexpected HTTP response: 403`): the `SonarSource/sonarqube-scan-action` setup step fetched `sonar-scanner-cli-8.1.0.6389-linux-x64.zip` through its own HTTP client and got **403**, while the very same URL answers **200** to `curl` on the same runner (verified: 61,626,644 bytes downloaded, `sonar-scanner --version` → `SonarScanner CLI 8.1.0.6389`). `.github/workflows/build.yml` now pins `SCANNER_VERSION: 8.1.0.6389`, caches the extracted scanner in `<workspace>/../.sonar-scanner-cache` (the workspace is cleaned by `actions/checkout`), downloads only on a cold cache, adds it to `PATH` and runs `sonar-scanner` with the same `SONAR_TOKEN` / `SONAR_HOST_URL` secrets; `actions/checkout` moved from the v4.3.1 SHA to **v5.0.0** (`fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09`), clearing the `Node.js 20 is deprecated` annotation. **Second, distinct cause found once the download worked:** the scan died with `Failed to query server version: Call to URL [.../api/v2/analysis/version] failed: null` because the local SonarQube stack was **down** — podman containers `sonar-cube-postgres` (exited ~41 h earlier, exit 0) and `sonar-cube-sonarqube` (state `Created`, never started after the runner moved to `templates/sonar-qube/actions-runner`), compose project the SonarQube compose folder of the runner machine. The stack was started (`podman-compose up -d`, falling back to `podman start`), `/api/system/status` answered `UP` (server id `75543C7E-AaEV4HO8IgntGSkuKsh7`, build 26.9.0.129388 — the same id as the last green run) and the failed job's rerun finished **`completed / success`** with `Communicating with SonarQube Community Build 26.9.0.129388`, `Analysis report uploaded in 89ms`, `ANALYSIS SUCCESSFUL` (run 39963094391). Open risk: the containers do not come back on their own after a migration/reboot despite `--restart unless-stopped`; the build depends on someone starting them.


### Changed — 2026-10-22

- Removed `--brainstorm-only` from the installer. A New Brain Storm remains
  included in the full Codex suite with its skill, scripts, helper and personas.
  Updated documentation and checks to use the full installation.

- Audited the installation guide's local links, section anchors and external
  documentation URLs; removed the broken link to a deleted internal report.

- Aligned the installation guide with OpenCode V2's `agents/` source and
  destination directories, corrected section numbering and updated cross-links
  after the user's documentation edits.

- Kept the installation guide focused on end-user setup and troubleshooting;
  removed development test-suite commands and the internal test-report link.

- Removed references to the former private project from nine public guides,
  specifications, backlog text and installer comments. Installation examples
  now use the OESC entry point and target OpenCode configuration; episodic
  history documentation points to the existing `core_memory` operations.

- Restored Codex methodology option 4, A New Brain Storm, with its adapted
  skill, existing four persona prompts and helper. The original workflow body
  and Bash algorithms are retained; native tools replace OpenCode tool names.
  The complete Codex installation includes this workflow and its resources.

- ORACLE may skip methodology selection only for an apparently standalone factual question when the surrounding context does not suggest further work. A lead-in such as needing a favor requires methodology selection first; ongoing tasks keep their existing methodology.

- Full Codex installation now copies the 24 project role prompts from
  `global/codex/rules` to the selected Codex home's `roles` directory and the
  seven helpers to `helpers`. The user's edited ORACLE remains the source;
  its runtime instructions now describe native tools, on-demand helpers and
  actual workflow dependencies. Tico and Teco remains the first recommended
  option when its helper, `be-judge` and `bot-forum` are installed. Removed the
  obsolete temporary ORACLE backup at the user's request.
- OpenCode installation also supplies the currently documented `agents/`
  directory while retaining `agent/` for existing consumers. Both host guides
  now document global helper installation, role discovery and injector paths,
  including Windows/WSL, custom homes and personal overlay configuration.
- Added fresh-profile startup/compaction file-injection checks, role/helper
  installation and backup scenarios, and installed OpenCode guide loading.

### Added — 2026-10-22

- Added the native Codex `context-inject` adapter, preserving the original
  file-loading engine unchanged. Startup and compaction load the existing
  Codex-home `roles/ORACLE.md` in full; native subagent labels support separate
  file lists. `--context-inject-only` installs it without changing MCP, memory
  or skills. Native lifecycle differences and hook trust review are documented.

- Added `global/codex` with the working core-brain MCP/native-hook adaptation,
  three portable memory skills and source hashes. The original plugin and engine
  files remain byte-identical to the OpenCode implementation. A small launcher
  gives MCP and hooks the same installed runtime environment.
- Added root `install.sh` and a shared Python installer selecting OpenCode V2
  or Codex, including Windows Codex with a WSL runtime. Existing global installer
  calls and `-s`/`-d` options remain supported. Installation merges configuration
  and memory identities, backs up changed existing files, supports no-write
  dry-run and leaves live records intact. Runtime provisioning is explicit.
- Added root `INSTALATION.md`, an agent installation/adaptation prompt in README,
  installer scenarios and Codex compaction contract checks. The guide describes
  native trust, fixed Codex identity and unsupported host contracts.

### Removed
- **PLUR references swept from the plugin docs and task list** (USER, 2026-10-04): `docs/troca-ferramenta.md` deleted (it documented the retired `opencode-mem` → PLUR swap — both tools are now removed from the system); the plugin `README.md` lost the "Coexistence with PLUR" and "Zero collision with PLUR" sections (written for the dual-run transition) and its acknowledgment paragraph now states the plugin is fully standalone; `INSTALACAO.md` §8 became "Standalone memory" and §12 no longer require `plur` next to `core-brain`; `TASKS.md` item 0.0 closed. Kept on purpose: the fork acknowledgment (README), the ported-code attribution (`engine/*` headers, `NOTICE`, `LICENSE-APACHE`) and historical specs/CHANGELOG entries.

### Changed
- **The `Build` workflow no longer uses `SonarSource/sonarqube-scan-action` — the scanner is downloaded with `curl` and invoked directly** (USER report, 2026-10-23: every push since 2026-10-22 failed with `Action failed: Unexpected HTTP response: 403`): the action's setup step fetched `sonar-scanner-cli-8.1.0.6389-linux-x64.zip` through its own HTTP client and got 403, while the very same URL answers 200 to `curl` on the same runner (verified: 61,626,644 bytes downloaded) — so the failing layer was removed instead of worked around. The workflow (`.github/workflows/build.yml`) now pins `SCANNER_VERSION: 8.1.0.6389`, caches the extracted scanner in `<workspace>/../.sonar-scanner-cache` (the workspace itself is cleaned by `actions/checkout`), downloads only on a cold cache, adds the scanner to `PATH` and runs `sonar-scanner` with the same `SONAR_TOKEN` / `SONAR_HOST_URL` secrets. `actions/checkout` moved from the v4.3.1 SHA to **v5.0.0** (`fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09`), clearing the `Node.js 20 is deprecated` annotation. Evidence executed locally 2026-10-23: the workflow YAML parses (`yaml.safe_load`) with steps `checkout` + `Install Sonar Scanner CLI` + `SonarQube Scan`; the install snippet downloaded and extracted the zip; `sonar-scanner --version` printed `SonarScanner CLI 8.1.0.6389` (exit 0). The 403 inside the action's HTTP client itself is still unexplained — the failure mode is bypassed, not diagnosed.
- **core-brain store default moved to `~/.config/core-brain/`** (USER decision, 2026-10-04): without an override the store now resolves to `~/.config/core-brain/` — records and vectors at the root, engine runtime at `~/.config/core-brain/runtime`, model weights at `~/.config/core-brain/models`, policy at `~/.config/core-brain/config.json` — instead of `~/.core-brain/`. Why: the USER wants the store under the OpenCode config directory. What changed: the code defaults (`index.ts`, `store.ts`, `engine/embedder.ts`) and the scripts `install-runtime.sh` / `prune-runtime.sh`; the live docs (`README.md`, `INSTALACAO.md`, `test/CONTRACT.md`, `TASKS.md`) now read the new path; ADR `docs/adr/0004-core-brain-store-moves-to-config-dir.md` records the decision and ADR 0001 carries the `Superseded by ADR 0004` pointer (data root only). Evidence: `check.sh` exit 0 (matrix 13/13 + timeline 8/8); `mcp/check.sh` exit 0 (Layer-A 19/19 + Layer-B 27/27); the existing store was copied `~/.core-brain/` → `~/.config/core-brain/` and verified `diff -r` = 0 differences over 3213 files with identical MD5 on the 22 store files. **Pending activation:** the `CORE_BRAIN_HOME` entry in project-generator's `global/opencode/opencode.json` still points at `~/.core-brain`, so the running MCP keeps using the old store until the USER updates that entry and restarts OpenCode; the old directory is deliberately **not** deleted until then.
- **EN consistency sweep — repo prose to English** (USER request 2026-10-02, plan `docs/temp/pt-to-en-translation-plan.md`): translated the remaining in-scope pt-BR prose to English across docs markdown, agent/helper markdown, plugin markdown, shell-script comments + user-facing messages, code comments, and `package.json` `description` fields. The only user-visible behavior change: the TUI sidebar label `Todos (n)` renamed to **`All (n)`** (`global/opencode/plugins/todo-list/tui.tsx`). Preserved verbatim (not prose): the five evidence fixtures in `docs/temp/`, `.bot-forum/*`, file/identifier names (`INSTALACAO.md`, `troca-ferramenta.md`, `rca-metodologia-pergunta-3x.md`), the quoted USER triggers in `core-brain-mcp.md` / `core-brain-migration-plan.md`, the quoted USER rulings/choices in `core-brain-v2.md`, the quoted PT counter-example labels in `ORACLE.md` (incl. `PARAR SIMULAÇÃO` and `"com a skill <id>"`), and `docs/temp/core-brain-mcp-user-criteria.md` (verbatim PT USER task). Evidence executed 2026-10-02: accent-set + wide word-net `rg` scans → zero in-scope hits (all residual hits classified as the intentional preserve set or English identifier/URL false positives — `todo` inside `todo-list` identifiers, `.com` inside URLs); `bash -n` clean on all modified `.sh`; JSON parse clean on all `package.json`; `bash global/opencode/plugins/todo-list/check.sh` → import smoke check + `tsc` typecheck OK ("All checks passed for: todo-list").
- **Removed the personal injection path from `context-inject/config.json` — the public repo no longer ships user-specific configuration** (`global/opencode/plugins/context-inject/config.json`; USER request 2026-10-02): the reserved `ALL` key carried the absolute personal path `~/.config/opencode/PERSONAL_RULES.md` (added in commit `cf30642`), which does not belong in an opensource repository. The personal injection now lives in the private **project-generator** repository at the same relative path, which is copied **over** this tree at install time (that repo's `src/install-global.sh` installs core-brain first and project-generator last). This file keeps only the generic `ORACLE` HOWTO injections (`TODO_TOOL_HOWTO.md`, `LAUNCH_LEDGER_HOWTO.md`), which resolve relative to the plugin directory. **Exposure note:** the personal path remains in this repository's git history (`cf30642`, already pushed to `origin/main`) — rewriting it is a git write and was NOT performed; that is the USER's decision. Evidence executed 2026-10-02: `python3 -c json.load(...)` on both copies → valid JSON; `grep PERSONAL_RULES` over the tree → zero hits outside journal/temp files; the overlay test in the project-generator repo → 10/10 PASS.

### Added

- **`CORE_BRAIN_HOWTO.md` — the session-close ritual, injected into every ORACLE session** (`global/opencode/plugins/context-inject/CORE_BRAIN_HOWTO.md` + the plugin's `config.json`; USER, 2026-10-06 — "create something similar … for the core brain so that it remembers to report at the end of the session what it learned, write the story and so on" (translated)): the V2 plugin hooks have **no session-end member** (A4 is UNKNOWN — no closing-ritual hook can be registered; `hooks.selftest.mjs` SKIPs A4), so the reminder rides the existing `context-inject` mechanism instead. The new HOWTO joins the `ORACLE` injections on `session.created` and `session.compacted` (beside `TODO_TOOL_HOWTO.md` + `LAUNCH_LEDGER_HOWTO.md`) and carries the three close steps — **write the episode** (`op: "episode"`, one per session close), **store the durable learnings** (`op: "store"`, one record per learning, nothing ephemeral or sensitive) and **report what was learned** (always close with the short user-facing summary, never silently) — pointing to the `core-brain-session-end` / `core-brain-memory` skills for the detail. The public repo keeps only the generic ORACLE entry (the personal overlay lives in project-generator). Evidence executed: `bash check.sh` → import smoke + `tsc` OK ("All checks passed for: context-inject"); both `config.json` copies re-parsed (JSON OK) after the edit; the new file sits beside the sibling HOWTOs, so the existing bare-filename resolution applies. Activation: mirror via project-generator's `./src/install-global.sh` (USER) — a new session gets the file at its first prompt (or after a compaction).

- **Learnings digest restored in the memory skills + session-end triggers widened** (USER, 2026-10-05 — "I want the same behaviour" (translated)): PLUR's end-of-reply `--- I learned:` digest is back in `core-brain-memory` (the agent shows the digest and stores each bullet explicitly — core-brain does not harvest the block yet); `core-brain-session-end` now triggers on plain satisfaction/closing ("ok", "thanks") and always closes with the visible summary; the stale "no automatic injection" note in the skills and in this file was corrected (the automatic layer A1–A3 landed 2026-10-04). Plugin-side parity (reading the block automatically + the closing ritual) registered as **Fatia 2b** in `TASKS.md`.
- **Memory skills added to the suite — `core-brain-memory`, `core-brain-create-memories`, `core-brain-session-end`** (`global/opencode/skills/`; USER, 2026-10-05) — the three skills were adapted from the PLUR project's skills (`plur-memory`, `plur-create-engrams`, `plur-session-end`) to the live `core_memory` contract (ops `who`/`store`/`recall`/`forget`/`feedback`/`episode`/`timeline`/`promote`): tool names remapped (`plur_learn`→`store`, `plur_feedback`→`feedback`, `plur_forget`→`forget`, `plur_similarity_search`→`recall`, `plur_session_end`→episode + stores); mechanics the store does not have yet are stated instead of taught (pin/dedup/supersedes are not built — recall-before-store + a `meta.supersedes` convention; unprompted behavioural rules belong in the always-loaded instructions); the session-end skill gains the episode step (`op: "episode"`). The files were first written into the personal project-generator repo by mistake; **moved here the same day** (USER correction — core-brain content lives in the core-brain repo). PLUR-format-specific subfiles were not ported (the target format is the core-brain record). Evidence: YAML frontmatter 3/3 parse OK; all three load via the `skill` tool (ORACLE session + a fresh session); trigger mapping verified (wrap-up → session-end; preference → memory; extraction → create-memories; recall → memory); functional dry-run (store + episode + recall) against the live store; reference sweep → zero `plur`/`engram` hits; move verified byte-identical with recorded sha256 (`fd362d1a…` create-memories, `122dd918…` memory, `165f2819…` session-end). Activation: the next `install-global.sh` run carries `skills/` to the mirror — the running `~/.config/opencode/skills/` still holds the pre-move copies until then.
- **core-brain gains the real retrieval engine — real semantic embedder, hybrid
  BM25+vector fusion by RRF, a stamped index and an optional reranker**
  (`global/opencode/plugins/core-brain/engine/`: `embedder.ts`, `fts.ts`,
  `fusion.ts`, `reranker.ts`, plus the plugin wiring; spec
  `docs/specs/fatia1-engine-plan.md`; USER, 2026-10-03): the retrieval path is
  no longer the `hash-ngram-v1` stub — the active embedder is the real
  sentence-transformer **`Xenova/bge-small-en-v1.5`** (`dim 384`, pooling
  **`cls`**, `dtype fp32`, loaded through `@huggingface/transformers@4.3.0` from
  a runtime provisioned outside the plugin tree). `recall` with a query is
  **hybrid**: a **BM25** leg (`k1 = 1.2`, `b = 0.75`, tokenizer v4) and a
  **vector** leg (cosine) fused by **Reciprocal Rank Fusion** (`k = 60`), with
  two core-brain refinements the PLUR original does not have — a vector-leg
  admission floor **`MIN_VECTOR_SIMILARITY = 0.05`** and a deterministic cosine
  tie-break (absent-from-vector leg is worst, then `id` ascending); `mode`
  (`hybrid` | `hybrid-degraded` | `bm25-only`), `reranked` and per-hit raw
  `legs` are reported. An optional cross-encoder reranker
  (`Xenova/ms-marco-MiniLM-L-6-v2`, **off by default**,
  `CORE_BRAIN_RERANKER=ms-marco`) is wired; a reranker failure degrades to the
  RRF order, never reorders silently. Every `vectors/<ns>/index.json` is
  **stamped** (`{ embedder, dim, revision, vectors }`, `revision` = the
  model-artifact fingerprint) and a namespace built by a different engine is
  **refused** with `STALE_INDEX` naming `reindex`; `core_admin reindex` rebuilds
  it and is idempotent. The engine seam became **asynchronous** — `invoke`
  returns a `Promise`, awaited by `store`/`recall`. **License:** the four ported
  `engine/` files derive from `@plur-ai/core@0.21.0` (Apache-2.0) alongside
  core-brain's own MIT files, so the package is now declared **`(MIT AND
  Apache-2.0)`** (`LICENSE`, `LICENSE-APACHE`, `NOTICE`). **Non-destructive:**
  the isolation matrix stays **13/13 PASS, exit 0**, the **7/7** offline search
  probes PASS, and the MCP check passes **19/19 Layer-A + 27/27 Layer-B**;
  `tsc` on the plugin sources reports **0 errors**; the `hash-ngram-v1` double
  is kept but only ever selected **explicitly** (offline fixture / v1 indexes),
  never chosen implicitly by the real path. **What did NOT land (pending, not
  claimed):** the engine runtime (`@huggingface/transformers@4.3.0` in
  `~/.core-brain/runtime`) is **not provisioned** in this environment, so the
  **E1** live run with the real model, the **AC8** offline verification and the
  measured **E8** runtime/weights cost remain **PENDING** (the README E8 table
  marks the two runtime lines `PENDENTE — not provisioned`; `install-runtime.sh`
  is the USER-run step). Docs: the plugin's `README.md` (Engine section) and
  `INSTALACAO.md` (§2).
- **The `core-brain` MCP server — the administration surface, zero runtime dependencies**
  (`global/opencode/plugins/core-brain/mcp/server.js`, `mcp/jsonrpc.js`,
  `mcp/check.sh`, `mcp/test/transport.selftest.mjs`; spec
  `docs/specs/core-brain-mcp.md`, slice G1+G3): a newline-delimited JSON-RPC 2.0
  server over **stdio** (no port, no daemon, no PID file) exposing **five**
  tools — `core_recall` (**global namespace only**, explicitly not an agent
  view), `core_status`, `core_doctor`, `core_receipt`, `core_admin`
  (`purge`/`reindex`/`export`/`import`/`compact`). The transport is implemented
  in the repo: **no `@modelcontextprotocol/*`, no `zod`, no runtime dependency**
  at all. The plugin tool `core_memory` gains two operations — `forget` (soft
  retire: recall excludes the record, its text stays on disk) and `feedback`
  (feeds the ranking tie-break `score → feedback.useful → retrievals →
  updatedAt`); the store format is extended **additively** (two optional record
  fields), so a store written by v0.1.0 opens unchanged. The MCP carries no
  per-agent identity by construction — measured: a local MCP process receives no
  `OPENCODE_SESSION_ID` and no agent key — so every identity-needing operation
  stays on the session-scoped `core_memory` tool and impersonation is impossible.
  **Non-destructive:** the plugin's isolation matrix stays **13/13 PASS, exit 0**;
  the 23 pre-existing agents and the four `CB_*` test agents are byte-identical;
  `~/.plur/` is untouched and the `plur` MCP stays connected alongside
  `core-brain`. Evidence, **executed 2026-10-02** (Node v24.15.0):
  `bash global/opencode/plugins/core-brain/check.sh` → **13/13 lines PASS**;
  `bash global/opencode/plugins/core-brain/mcp/check.sh` → **18/18 lines PASS**;
  `opencode2 mcp list` → `core-brain` **connected** AND `plur` **connected**;
  live probes by the dedicated agents `CB_ALPHA`/`CB_BETA`/`CB_GAMMA`/`CB_DELTA`
  returning the expected JSON and the expected refusals (`agent 'CB_GAMMA' cannot
  write to 'global': no global access`; `agent 'CB_ALPHA' cannot write to
  'agent:CB_BETA': target is private — cross-agent write not allowed`); an
  unlisted agent resolves to the default policy `{ private:false,
  hasGlobalAccess:true }`. Docs: the plugin's `README.md` (MCP section) and
  `INSTALACAO.md` §11. **Note for the operator:** the `opencode.json` key for a
  local server's environment is **`environment`**, not `env` — an `env` block is
  silently ignored (measured).
- **New plugin `core-brain` v0.1.0 — per-agent memory isolation for OpenCode V2**
  (`global/opencode/plugins/core-brain/`: `index.ts`, `store.ts`, `types.ts`,
  `package.json`, `tsconfig.json`, `shims.d.ts`, `config.json` seed, `LICENSE`,
  `README.md`, `INSTALACAO.md`, `check.sh`, `test/`; plus the four dedicated test
  agents `global/opencode/agent/CB_{ALPHA,BETA,GAMMA,DELTA}.md` with `mode: all`
  and an inherited model): one `core_memory` tool (`who` / `store` / `recall`)
  and the access matrix of `docs/core_brain_specification.md` §4 implemented
  exactly — a private namespace per agent, an optional shared `global` namespace,
  cross-agent writes always refused, unlisted agents fail-closed, and
  `InvalidConfigurationError` at init for a `private:false` +
  `hasGlobalAccess:false` row. Real per-namespace vectors with an in-process
  cosine top-k, atomic JSON persistence under `~/.core-brain/` (override
  `CORE_BRAIN_HOME`), and a **declared** offline stub embedder
  (`hash-ngram-v1`, 256 dims; a production semantic embedder is a follow-up).
  **Non-destructive:** nothing pre-existing was modified — the plugin is
  auto-discovered from the `plugins/` directory (no `opencode.json` entry), the
  `prompt` hook is inert (it never edits the user's prompt nor injects into the
  system block), and it is a fork/substitute of PLUR Memory (MIT, with the PLUR
  acknowledgment) sharing no dependency, data directory, env var, port, cache or
  tool namespace with PLUR. Evidence, **executed 2026-10-01** (Node v24.15.0):
  `opencode2 plugin list` → **8 plugins** including `core-brain`;
  `opencode2 debug agents` **23 → 27**, none removed, the 23 pre-existing agents
  byte-identical; `bash global/opencode/plugins/core-brain/check.sh` → **8/8
  matrix lines PASS**, exit code `0`; three real headless smokes (`CB_BETA`,
  `CB_GAMMA`, `CB_ALPHA`) returned the expected JSON and the expected refusals
  (`no global access`; `target is private — cross-agent write not allowed`);
  `~/.plur/` untouched and the `plur` MCP still `connected`. Activation: mirror
  via `bash global/opencode/install-global.sh` (USER) plus `opencode2 reload`.
  Docs: the plugin's `README.md` and `INSTALACAO.md`.
- **`bot-forum` reaches the config files — the Tico&Teco helper migrated and all the methodology helpers reference the forum** (`helpers/METHODOLOGY_TICO_AND_TECO_THINK_HELPERS.md`, `helpers/METHODOLOGY_BATMAN_E_ROBIN_HELPERS.md`, `helpers/METHODOLOGY_SCRUM_TEAM_HELPERS.md`, `helpers/METHODOLOGY_ORACLE_DOES_IT_ALL_HELPERS.md`, `agent/ARCHITECT.md`; USER, 2026-09-30, decision D7 of the bot-forum grill): the shared channel of a task now lives in the `bot-forum` skill (project-generator repo) and **each helper points there**. Tico&Teco stops opening `docs/forum.md` and opens `.bot-forum/forum-<session id>.md` — **one file per session** (the launcher's id), **no archive** (the id already separates the tasks), the path travels in every brief and the `[REQ]`/`[ANS]` mail rides on top of the append-only format; `agent/ARCHITECT.md` carries the same reference in its "Authority over the DEVELOPER" rule. Batman e Robin gains the forum rule (Robin has no shell nor subagents — `[REQ]` is how it reaches what it cannot run), scrum-team the same, `ORACLE does it all` opens at startup (record only); A New Brain Storm keeps its own forum (explicit exception in the skill). Activation: mirror via the project-generator `./src/install-global.sh` (USER, done 2026-09-30). Executed evidence: the `batman-e-robin` skill reloaded **from the mirror** carries the new forum section, and a real run of Batman e Robin (session `ses_f1d182d30ffenzF1Cdr8cvXBtd`) produced a true `[REQ]`/`[ANS]` pair on disk (`orchestrator/.bot-forum/`).
- **`DEVELOPER` gains Mode B (Batman e Robin) with precedence over the Scrum mode — the
  low autonomy was not only the flow skill's fault** (`global/opencode/agent/DEVELOPER.md`,
  `global/opencode/helpers/METHODOLOGY_BATMAN_E_ROBIN_HELPERS.md`,
  `global/opencode/agent/ORACLE.md` item 5; USER, 2026-09-30, after the `batman-e-robin` v2
  rewrite): the agent prompt carried Scrum absolutes that **contradicted** Batman e Robin
  (*"Never contact the ORACLE directly"*, a TESTER that does not exist in this flow, a handoff
  to the USER) — while the flow forbids all three. `DEVELOPER` now resolves its **operating
  mode BEFORE anything else** (unknown mode → STOP and report, never guess): **Mode A = Scrum
  (default)** with the pre-existing rules now explicitly scoped `(Mode A)`, and **Mode B =
  Batman e Robin**, which **takes precedence and REPLACES** them — the brief is a contract from
  the ORACLE/Batman; the ORACLE is the only interlocutor (the "never contact the ORACLE" rule is
  **Mode A ONLY**); there is no TESTER and no ARCHITECT ("start by validating that tests fail"
  does not apply); the developer never hands off to the USER; he **owns the HOW** and stops
  **only** to cross the WHAT, on an ambiguous/impossible criterion, or on an unpredicted
  destructive action — any other HOW doubt he decides and records; the report carries files
  touched · HOW decisions · commands + digest · self-check per criterion · the visual line; he
  loads the `batman-e-robin` skill and states `SKILL LOADED: batman-e-robin`. Governance in
  Mode B reads only the generic `SUBAGENT-HELPER.md` (the SCRUM helper does not apply). The
  persona keeps arguing with evidence, now with ARCHITECT → Batman. `DEVELOPER_EXTENDED`
  inherits automatically (it is a pointer to the canonical file). The helper states the WHAT/HOW
  split, serial dispatch, Batman's re-execution of the acceptance criteria and the closed
  takeover. The ORACLE menu line dropped *"executes the precise mechanical brief"* for **"owns
  the WHAT … does NOT implement; the DEVELOPER (Robin, Mode B) owns the HOW"**. Executed
  evidence: none — config/prompt change; proof is the mirror apply (below) plus a real run of
  the flow. Activation: mirror via `./src/install-global.sh` (USER).
- **ORACLE: "Skill duty" — a skill named by the USER is mandatory, and it is loaded
  before any other work** (`global/opencode/agent/ORACLE.md`, the `<IMPORTANT>` block
  at the **top** of the prompt + a bullet in `Rules`; USER, 2026-09-20): in
  OpenCode V2 an `@name` written in the prompt is **plain text** (the API does not
  expand it into a link), so the one who must honour it is the agent. The block is the
  first thing the agent reads and locks in: (1) scan the request BEFORE the
  methodology gate, in the explicit forms (`@<id>`, "use a skill <id>", "with a skill
  <id>", bare ID — the `@` is never part of the ID) and in the **indirect forms**
  ("the skill from job #36", "the skill we used in job N"), resolved from history
  (the orchestrator base / the OpenCode base), never by guessing — without certainty,
  the USER is asked; (2) load the skill with the `skill` tool right AFTER the gate and
  BEFORE reading files, planning, answering or delegating; (3) say out loud
  `SKILL LOADED: <id>` (or `SKILL NOT FOUND: <name>` + a question to the USER — never
  proceed in silence); (4) the fallback of reading `~/.config/opencode/skills/<id>/SKILL.md`
  when the `skill` tool does not list the name; (5) passing the duty to whoever is
  delegated to — a brief to a subagent that names a skill carries, verbatim, the order
  to load it and to declare the load; (6) "I already used it in another job" is never
  a load, and declaring a skill applied without the `skill` tool call in this session
  is false.
  Measured reason: in Jobs #24, #27, #34, #36 (`use a skill @run-meter`) and **#42** the
  prompt named the skill and it was **never loaded** (2026-09-20).
  Verified after the fix: (a) a fresh headless session in the shape of Job #36
  (`opencode run --agent ORACLE --model deepseek/deepseek-v4-flash-vision-exp`) —
  the `skill` tool was the **only and first** call, with `{"id":"run-meter"}`, and the
  line said was `SKILL LOADED: run-meter` (ses_f4083d6c9ffeZB8sMRjFl4Ts51); (b) the
  very session of Job #47, whose request names the skill **by indirect reference**
  ("the skill from job 36"), loaded `run-meter` and `be-a-master-developer` right after
  the methodology gate. The `~/.config/opencode` mirror was refreshed by the alias
  `octu` (`src/install-global.sh`) and confirmed identical to the source.
- **Orchestrator subproject — spec accepted, construction deferred**
  (`docs/specs/orchestrator.md`, `orchestrator/CONTEXT.md`,
  `orchestrator/docs/adr/0001-pause-aborts-the-engine.md` (superseded) and
  `0002-pause-is-light-and-never-aborts.md`,
  `orchestrator/docs/gpu-measurement.md`, backlog entry in `TASKS.md`): the
  platform that queues the USER's demands and drives them through the OpenCode
  HTTP API — strictly one job at a time, light pause (interrupt only, confirmed
  by the engine's own GPU usage), `RESPIRO` between jobs, decisions taken by the
  Oracle while a job was blocked shown as a table at the end. Locked decisions
  D1-D14, criteria AC1-AC13. Also records two measured findings: the OpenCode
  2.0.6 client-side bug that hides an API-created session from the TUI list, and
  the SGLang abort semantics (no session scope; an abort returns an empty body,
  so it confirms nothing).

### Fixed

- **`@oesc/context-inject` 0.1.1 — the HOWTOs are no longer prepended to the USER's message**
  (USER, 2026-09-23; `global/opencode/plugins/context-inject/index.ts`, `package.json`):
  the plugin delivered the content of `TODO_TOOL_HOWTO.md` + `LAUNCH_LEDGER_HOWTO.md`
  (agent ORACLE, events `session.created` and `session.compacted`) by writing into the
  mutable draft `event.prompt.text` — which the host documentation describes as the USER's
  canonical input — and the content appeared **glued in front of the USER's message** in a
  new session and, again, after each compaction. Delivery now goes through a **durable
  `synthetic` message** (`ctx.session.synthetic({ sessionID, text })`, the same mechanism
  as `opencode-anti-loop` 0.3.6): outside the USER's voice, persisted in the log and
  surviving compaction. The prepend stays as a **legacy fallback** for a runtime without
  that surface (logged as `prompt prepend fallback`), and the stateless step is kept —
  `synthetic` does not count as user activity in the post-compaction window scan, so the
  two rules (`isFirstPrompt`, `pendingCompactionWindow`) do not change. Verification:
  `bash check.sh` (native TS import smoke + `tsc` typecheck) → **All checks passed for: context-inject**.
- **`@oesc/todo-list` 0.2.2 — the `TODO: …` reminder no longer speaks in the USER's voice**
  (USER, 2026-09-23; `global/opencode/plugins/todo-list/index.ts`, `todo-list-spec.md`
  Q6/§5.1/§7/Q15, `README.md`): the plugin delivered the reminder by editing
  `event.prompt.text` in the `prompt` hook — and the host documentation says, verbatim,
  that edits of that hook **"become the canonical persisted user input"**. Measured result
  in real sessions: the line `TODO: 12 items — update it if something changed.` stayed
  **glued to the USER's message**, and the transcript read as if the USER had written it.
  Delivery now is **system context**: `ctx.session.hook("context")`
  → `event.system.push({type:"text", text: line})` (the `system` block is rebuilt by the
  host on every request to the model, so it **never accumulates** in history). The line
  that fires the reminder is kept intact (a single one, only with a non-empty list; guards
  `Array.isArray(event?.system)` for degraded runtimes, and the hook still never breaks
  prompt admission). It is the same defect family as `opencode-anti-loop` 0.3.6 (which
  used `ctx.session.prompt`) — fixed the same day. **Activation in the mirror is still
  pending** (`./src/install-global.sh` + `opencode service restart`), which is the USER's step.

### Changed

- **core-brain: an agent absent from `config.json` is no longer fail-closed — it gets the default
  policy `private:false` + `hasGlobalAccess:true`, and a configured row that omits `private` and/or
  `hasGlobalAccess` takes the same defaults** (`global/opencode/plugins/core-brain/store.ts`; USER,
  2026-10-02): `requirePolicy()` now returns the configured policy or a synthesized
  `{ name, private:false, hasGlobalAccess:true }` instead of throwing `agent '<name>' is not
  configured in core-brain config.json` (that string is removed from production); in
  `loadPolicies()`, a field whose key is **absent** (`undefined`) resolves to its default
  (`hasGlobalAccess` → `true`, `private` → `false`), while a **present non-boolean still throws**
  `InvalidConfigurationError` (the defaults are a missing-key rule, not coercion) and the
  **unchanged** invalid-row rule still throws for `private:false` + `hasGlobalAccess:false`. This is
  a **deliberate reversal of fail-closed** (spec §10): an unlisted agent — and, if `config.json` is
  missing or empty, every agent — now participates in the shared `global` namespace; its namespace
  does **not** join another agent's public read union and is not readable via `from:"agent:<X>"`
  (spec §4.3; rejected alternative: disk namespace discovery). The isolation matrix grew from 8 to
  **13 lines**; `bash global/opencode/plugins/core-brain/check.sh` → **13/13 matrix lines PASS**,
  exit code `0`.
- **Tico&Teco: the ARCHITECT hands the plan to the ORACLE, and the debate now lives in `docs/forum.md`** (USER, 2026-09-20; `helpers/METHODOLOGY_TICO_AND_TECO_THINK_HELPERS.md`, step 3): on the local engine (SGLang) the ARCHITECT can no longer launch the DEVELOPER — depth <= 1, enforced by the `sglang-guard` plugin —, so the ORACLE launches the DEVELOPER with the ARCHITECT's plan, **one agent at a time**, and the ARCHITECT ↔ DEVELOPER conversation travels through **`docs/forum.md`**: opened FRESH at the start of **each task** (the previous one is archived as `docs/forum-<AAAAMMDD-HHMM>.md`), with a header identifying the task, *append-only* from then on, one entry per agent with `## <AGENT> — <YYYY-MM-DD HH:MM>`, and **entries of two tasks in the same file are a defect**. The ORACLE relays only the path (never glued text — rules 13/14) and the ARCHITECT keeps the authority (directs, reviews, rejects). On a remote provider the direct ARCHITECT → DEVELOPER call stays as it was; the forum remains the record.
- **`agent/ARCHITECT.md`: "sole relay" becomes authority without launch** (USER, 2026-09-20; GOLDEN RULES): the bullet now says that the ARCHITECT is the sole authority over the DEVELOPER but **never launches it** — a level-1 subagent launches nothing (AGENTS.md rule 19) —, that the ORACLE launches and carries, that the brief and the verdicts travel as file paths, and that the DEVELOPER never argues with the ORACLE (conflicts come back through the ARCHITECT).
- **Agent take-over rule: 3 informed attempts + USER permission**
  (`global/opencode/agent/ORACLE.md`, "Orchestrator Responsibilities"): a
  stalled/failed agent is now redispatched up to **3 attempts**, each retry
  carrying the context of what the previous attempt had done (informed
  redispatch; a blind resend is forbidden); even after the 3rd failure the
  ORACLE does **not** take over on its own — it reports to the USER and asks
  for permission first. Replaces the former immediate
  "no response → take over the work" behavior. Aligns the agent team with the
  flow skills kept in the taulukko/project-generator repo (`be-judge`,
  `batman-e-robin`, `scrum-team`, `spec-to-real-world`).
- **Source-of-truth split during migration** (taulukko/project-generator
  `global/opencode/AGENTS.md` §9): agents + helpers live in this repo
  (`core-brain/global/opencode/`), skills still live in
  taulukko/project-generator (`global/opencode/skills/`); the legacy copies of
  `agent/` and `helpers/` in the project-generator repo are deleted leftovers.
  To be collapsed back to a single source when the migration completes.

## [0.3.0] — 2026-09-11

### Changed

- Plugin layout is now **single-folder**: each plugin lives entirely at
  `global/opencode/plugins/<name>/` — source, distribution artifact and npm
  package root in one folder; `check.sh` (import smoke check + typecheck)
  replaces the old `build.sh` copy step. Applies to `todo-list` and
  `context-inject`; the former top-level project folders are removed.

### Added

- `global/opencode/plugins/context-inject/` — `@oesc/context-inject` OpenCode
  V2 plugin: injects
  configured files into sessions at the true start (first admitted prompt) and
  after a completed compaction, per agent (`injections.agents.<AGENT>`,
  reserved `ALL` key); stateless semantics derived from the durable session
  log; config via `options.configPath` or `<pluginDir>/config.json`.
  Migrated from the internal `taulukko-inject-context` plugin (renamed;
  site-specific defaults removed: neutral default log path, cleaned identity
  strings, V1 legacy files dropped); npm-ready manifest
  (`@oesc/context-inject`, `publishConfig` public, `files`).
- `global/opencode/agent/` + `global/opencode/helpers/` — the OESC **agent
  team** (ORACLE, ARCHITECT, DEVELOPER, TESTER, DOCUMENTATION_WRITER, the four
  Brain Storm personas, plus the `_EXTENDED` pointer variants) and the
  flow/subagent helpers, migrated from the internal taulukko config; README §4
  documents each role.

## [0.2.1] — 2026-09-11

### Changed

- Guidance (tool description + injected how-to): before adding an item, check
  the existing list for a fitting **parent** and nest sub-steps
  (`after: <parent id>` + `depth: <parent depth + 1>`) instead of defaulting
  everything to the root.

## [0.2.0] — 2026-09-11

### Changed

- `todo-list` 0.2.0 — structured list: items carry an optional `depth`
  (0 = root). The hierarchical numbering (`1)`, `1.1)`) is **derived from
  order + depth** at display time (tool dump + sidebar panel) — never stored
  and never written by the agent; legacy text prefixes are stripped on input
  and display. `add` accepts `after: <id>` to insert right after an item;
  level jumps are clamped and reported (`issues`). Spec updated (Q8, §5.2,
  §6).

## [0.1.0] — 2026-09-11

### Added

- `todo-list/` — `@oesc/todo-list` OpenCode V2 plugin (contract:
  `todo-list/todo-list-spec.md`):
  - Server entry (`src/index.ts`): single `todo` tool (ops `read` / `write` /
    `add` / `update` / `remove` / `clear`; stable integer ids; statuses
    `pending` / `in_progress` / `completed` / `cancelled`; priorities
    `high` / `medium` / `low`) and a prompt hook that injects **at most one
    line per round**, only when the session's list is non-empty.
  - TUI entry (`src/tui.tsx`): live sidebar panel
    (`append: "sidebar.content"`, below the MCP block) with glyphs
    `[ ]` `[~]` `[x]` `[!]` and strikethrough for `completed` / `cancelled`
    items; hidden when the list is empty.
  - Storage: per-session JSON at `~/.local/share/opencode-todo/<sessionID>.json`
    with atomic writes (tmp + rename). OpenCode's DB is never touched.
  - Tooling: `build.sh` (import smoke check + optional typecheck + copy into
    `global/opencode/plugins/todo-list/`), `README.md`.
- `global/opencode/install-global.sh` — mirrors `global/opencode/.` into
  `~/.config/opencode/` (same interface as the taulukko installer:
  `-s` / `-d`; aborts when the source is missing).
- `global/opencode/install-vars.sh` — writes `OESC_CORE_BRAIN_HOME` into the
  user environment (`/etc/environment` when writable, plus a marker block in
  `~/.bashrc`; idempotent re-runs).

### Integration (host repo: taulukko/project-generator)

- `global/opencode/opencode.json`: `todo` permission — global deny + ORACLE
  allow (same pattern as `journal-log`).
- `src/install-global.sh`: calls this repository's installer when
  `OESC_CORE_BRAIN_HOME` is set (spec §10 wiring).
