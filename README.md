# OESC — Open Electric Sheep Count

> **The version lives in `package.json`.** `npm run build` raises its patch (1.3.0 → 1.3.1); the minor and the major change by hand and writes
> the same number to `global/opencode/plugins/core-brain/VERSION`, which the installer copies to
> `~/.config/opencode/plugins/core-brain/VERSION` — so an agent reads the running version with
> `cat ~/.config/opencode/plugins/core-brain/VERSION`. Never edit either number by hand.
> **An install older than 1.2 must migrate before it is used: see [UPDATE.md](UPDATE.md).**

> **Name.** OESC = **O**pen **E**lectric **S**heep **C**ount. "Open" = open source;
> "Electric Sheep" = the Philip K. Dick reference (*Do Androids Dream of Electric
> Sheep?*) — the agent/artificial-mind imagery; "Count" = counting sheep to fall
> asleep, i.e. the **sleep/consolidation ("dreams")** at the heart of the project.

**OESC** provides an **open-source AI framework for OpenCode V2 and a core-brain adaptation for Codex**: a growing
set of **agents**, **skills**, **plugins**, and an **enhanced memory** for LLM
agents — shipped as a complete suite and **prepared for OpenCode V2**
([OpenCode V2 documentation](https://opencode.ai/v2/docs/)).

The suite ships **todo** (§1), **context-inject** (§2), core-brain
memory engine, and the **agent team** (§4). `opencode/codex` contains the working
memory MCP/hook adaptation, native file injector, role prompts, global helpers
and memory skills. The broader tiered-memory, dreams and
mental-map design in §3 remains a roadmap, beyond the implemented memory store.

---

## Getting started

Install [Node.js 24](https://nodejs.org) or newer first. Then, on Linux, macOS or Windows:

```bash
npx @oesc/core-brain install
```

It asks which clients to install for (OpenCode, Codex, Claude Code — it shows the ones it finds) and which
one is the main client, where the dreams run. It installs everything core-brain has for each of them,
merging its entries into your configuration without replacing anything of yours, and keeps the
`core-brain-mcp` service running (systemd on Linux, launchd on macOS, a logon task on Windows).

```bash
npx @oesc/core-brain doctor      # check that it is installed and running
npx @oesc/core-brain update      # install again with the same answers
npx @oesc/core-brain uninstall   # remove what it added; your memories stay
```

Run them from any folder outside a copy of the core-brain repository, for example your home folder
(`cd ~`). Inside one, npx finds core-brain's own `package.json` and answers `core-brain: not found`.

No questions: `npx @oesc/core-brain install --yes --clients opencode,claude --main opencode`.
`--dry-run` shows what would change. The older ways below still work.

**New versions.** The service looks at npm once an hour. When a newer version is out, your agent tells you
once per session and asks whether to install it; it runs the update only if you say yes.
`CORE_BRAIN_OFFLINE=1` turns the look off.

**The service key: nothing to do.** Other accounts on the same computer can reach the service's port, so
the service answers only callers that show a key. The installer makes the key in
`~/.config/core-brain/service-token` (only you can read it) and gives it to your agents; you never type it,
and installing or updating never asks about it: it keeps the key it finds, or makes one when there is none.
Only if you think someone read it, force a new one with `cd ~ && npx @oesc/core-brain reset-token`. Every
agent session that was open before then tells you it must restart (OpenCode: restart OpenCode; Claude Code
or Codex: restart that session). Memories and schedules are kept.

**Or install by giving your coding agent the prompt below.**

```plantext
Visit https://github.com/open-eletric-sheep-count/core-brain and follow the "Agent Instalation Instructions"
```

# 

## Agent Instalation Instructions

For Claude Code, see [INSTALATION.md, section 4b](INSTALATION.md#4b-claude-code).

Set the target CLI to `opencode`, `codex`, or the name of another CLI that needs an explicit adaptation. The agent should inspect your machine and existing configuration,
then execute and verify the installation. The complete manual is
[INSTALATION.md](INSTALATION.md) at the repository root.

```text
Install OESC core-brain from
https://github.com/open-eletric-sheep-count/core-brain.git.
Target CLI: <opencode | codex | another CLI name>.
Checkout location: <choose a suitable local workspace or reuse my checkout>.

1. Inspect the OS, shell, target CLI/version, Node, existing skills,
   MCPs, hooks and memory paths. Read applicable local AGENTS.md instructions.
   Reuse an existing checkout after inspecting its branch and local changes;
   otherwise clone the Git repository to the selected directory. Preserve work.
2. Read README.md, the root INSTALATION.md and `npx @oesc/core-brain --help`. Check the
   target CLI's current official plugin/skill/MCP/hook documentation. Plan the
   steps and define focused tests before changing installation behavior.
3. Run npx @oesc/core-brain install --clients <clients> --dry-run, then
   npx @oesc/core-brain install --clients <clients> with the correct options. Reuse an already
   provisioned real runtime instead of reinstalling it unnecessarily. Select
   --memory-home, --runtime-dir, --models-dir and --skills-dir as needed.
   Full installation also installs global helpers and role prompts. For Codex,
   source global/codex/rules maps to CODEX_HOME/roles, and helpers maps to
   CODEX_HOME/helpers. Check injector file paths in the installed layout as
   explained in INSTALATION.md; keep custom installed configuration when updating.
   For Windows Codex using WSL, run the installer in the selected distro/user,
   target the Windows Codex and skills directories, and use --wsl-distro and
   --wsl-user. Read the manual's concrete example before running that command.
4. Preserve unrelated settings, MCPs, hooks, identities, existing memory and
   credentials. Review the dry-run, use the installer's backups and never put
   runtime packages, model weights or personal records in the Git repository.
   Register each plugin only once. Follow native hook review/trust requirements.
5. For another CLI, do not pretend the installer already supports it. Verify
   its MCP stdio registration, skills/instruction discovery, fixed or per-role
   identity, startup/prompt hooks and compaction transcript contracts. Reuse
   the original engine and map those host events through a small host adapter.
   Pass actual discarded/retained message parts for the named session, inject
   recalled context through that CLI's supported channel, and leave the native
   compaction summary under host control. Preserve the original learning and
   retrieval logic without added filters, cuts or summaries. Document missing
   lifecycle support, context-inject portability and isolation differences.
6. Run appropriate isolated tests. Start a fresh real target CLI, confirm its
   actual tool/skill catalog and a controlled memory store/recall, then exercise
   trusted automatic hooks, compaction and restart/resume where supported.
   Clean up test resources. Do not call the task complete until the installed
   CLI is running and the promised behavior has been verified; report any
   unavailable capability or remaining user trust step explicitly.
```

The one entry point is `npx @oesc/core-brain`, on Linux, macOS and Windows.
Each OpenCode plugin remains self-contained under `global/opencode/plugins/`.
Codex uses `global/codex/adapters` rather
than loading the OpenCode plugin contract directly. See the manual for runtime
provisioning, policy merging, backups, compatibility and rollback.

---

## Framework Components

### 1. Todo List — `@oesc/todo-list`

A **session todo list** the assistant maintains and the user watches live:

- the `todo` tool — one tool, granular ops (`read` / `write` / `add` / `update` /
  `remove` / `clear`), stable ids, hierarchical items;
- a **live sidebar panel** showing the current session's list (hidden when the
  list is empty);
- one list per session, stored locally at `~/.local/share/opencode-todo/` —
  OpenCode's DB is never touched.

Contract, details and configuration: [`global/opencode/plugins/todo-list/`](global/opencode/plugins/todo-list/).

---

### 2. Context Inject — `@oesc/context-inject`

Injects **configured files into sessions**, per agent:

- at the **true start** of a session (its first admitted prompt), and
- **after a completed compaction** (re-injection).

Config-driven (`injections.agents.<AGENT>`, with the reserved `ALL` key for
every session); **stateless** — both decisions derive from the durable session
log, so behavior survives service restarts. Relative file paths resolve against
the plugin directory.

Contract, details and configuration: [`global/opencode/plugins/context-inject/`](global/opencode/plugins/context-inject/).

### 2.1 Skill usage — `skill-usage`

Records **which skills are really used** on this machine, so the USER can delete the ones he never
uses: one line per `skill` call (`at`, `session`, `skill`) plus the first day each skill was seen —
the only honest «installed on», since a skill folder's own date belongs to whichever sync touched it
last. A report (`node report.mjs`) lists uses, last use and the never used.

Off switch: `plugins/skill-usage/config.json` → `{"enabled": false}`. **On by default** (USER,
2026-12-12). It writes only inside `~/.local/state/opencode/`, and its two files are backed up
beside the memory database.

Contract, details and configuration: [`global/opencode/plugins/skill-usage/`](global/opencode/plugins/skill-usage/).

### 2.2 Skill gateway — `skill-gateway`

An **index of your own skills**, kept current by a watcher that rescans the configured folders every
30 seconds: new skills appear, deleted ones disappear, and the file is only rewritten when something
changed. Agents can then **ask** which skill fits a task instead of every description being injected
into every context.

`skills_search` matches by **words and meaning**: each skill's points mix its word score (30%) with the
similarity of its description to the question (70%, core-brain's multilingual model), so a question in
other words or another language still finds the skill. The skills' vectors are kept in
`~/.config/core-brain/skills.db` and recomputed only when a description's MD5 changes; without the
model, the search answers by words alone.

A skill folder may also hold **`search-questions.txt`**: five questions, one per line, the way someone
asks for that task without the skill's name. Core Brain's service trains the search on them by itself,
on the CPU, within 30 seconds of the file appearing or changing, so a new skill is found as well as the old ones. Skills without
it are installed after **one question**, asked through the main session (never a subagent): on «yes» a
background subagent takes five skills at a time through the shell command the notice carries
(`onboarding-cli.mts`), while the service's training rests by itself
(`trainingRestPercent`, default 10% of the time on one processor, divided by the machine's processors) at
below-normal priority, and the main session shows the progress every 10%, following the
fixed templates of the `skill-onboarding` skill. A skill found only in a client's home folder (`~/.claude/skills`,
`~/.agents/skills`, `~/.codex/skills`) is reported once.

Installing the plugin is enough — it starts the watcher by itself, and **only one**: the lock and its PID
stop a second session from starting a second copy. Nothing leaves the machine.

**Where it looks** is configuration, not code: `plugins/skill-gateway/config.json` → `sources` (folders,
first wins) and `intervalSeconds`. This public repository ships the default — `~/.config/core-brain/skills`, the folder the installer fills
from `global/skills` (the one skills folder for every client).
A private overlay replaces that file; pointing `sources` at one shared folder (for example
`~/.config/skills`, used by OpenCode, Codex and anything else) makes one skills library serve every
application, with no restart: the change lands within `intervalSeconds`.

**Only skills in the `SKILL.md` standard are indexed.** A skill is a folder named after its id
(lowercase, hyphens) holding a file named exactly `SKILL.md`, which opens with a YAML header:

```markdown
---
name: <id, equal to the folder name>
description: <what the skill does>. Use when <the task, in the words someone would search for>.
---
```

The description is the only text the search reads: end it with a `Use when …` sentence (measured: it
doubled how often a question in other words finds the skill first), write it in English, keep it under about 600
characters, and put it between double quotes when it contains `: `. A folder without `SKILL.md` is
skipped — `build` prints it — and the skill can never be found.

**Access is focus, not security.** The same file can name, per skill, the **agents** that may see it
(`skills.<id>.agents`); a skill absent from that map belongs to everyone, so a fresh install restricts
nothing. It shapes what the gateway **shows and loads** — it does not stop an agent that insists, since
the `SKILL.md` is still readable and the `skill` tool still loads it. A real block is a `permissions`
decision in `opencode.json`, and it is the USER's.

Contract, details and configuration: [`global/opencode/plugins/skill-gateway/`](global/opencode/plugins/skill-gateway/).

The [Codex adapter](global/codex/adapters/context-inject/README.md) uses native
`SessionStart` and `SubagentStart` hooks with the original file-loading engine.
It is installed with the Codex client (`npx @oesc/core-brain install --clients codex`).
By default it reads `roles/ORACLE.md` in the selected Codex home on root startup
and after compaction, with complete context delivery. Full suite installation
supplies the project-edited ORACLE and global helpers; injector-only installation
requires that role file to exist separately. Its
README documents native event timing, trust review and compatibility limits.

---

### 3. Memory — the OESC memory system (Not fully implemented yet.)

The original core of OESC: a **hierarchical memory system for LLM agents** —
short/medium/long-term memory, **consolidation ("dreams")**, and a **mental
map** (spreading activation). It builds on the memory engine and OpenCode
integrations shipped in this repository.

> Status: **Draft — spec not yet written.** See [TASKS.md](TASKS.md).

#### How a query is answered

![How the memory is queried: two retrievers, RRF fusion, reranker, block](docs/diagrams/memory-retrieval.svg)

The query goes through two independent retrievers — a **local multilingual encoder** (meaning) and
**BM25** (terms) — whose rankings are fused by **RRF**, and only then shaped into the block that enters the model's context (up to 5 global memories plus up
to 5 from the agent's own space). With **no query** — session start, when there is no prompt, no
history and no speech — none of them runs: the block is ordered by strength (usefulness votes, then
retrievals, then date).

#### The dream switch (`dreams`) — experimental, off by default

Consolidation is **experimental and spends tokens**: a night opens **one session** to write the
unions of the whole night, and every pass also ages the whole base by one point. So `dreams` in
`config.json` is a master switch, and it is **off unless it is literally `true`**:

- **`"dreams": false`** (the default shipped here) — the scheduler does nothing, the `dream` op is
  refused, and `dream.sh now` / `dream.sh synthesize` exit 3 with the reason. Episodes keep waiting;
  nothing is marked, nothing is written.
- **`"dreams": true`** — the feature is on, still bounded by `dreamPerDay` (default 1),
  `dreamIdleHours` (default 4) and `dreamEpisodesPerPass`.

**How to make it run by itself:** the `crontab` plugin — `INSTALATION.md` §3.2. Its clock
runs in the core-brain service when that is installed, and in OpenCode otherwise. On demand, without a
scheduler: `dream.sh now`.

The community default in this repository is `false`; the taulukko install overrides it to `true` in
its own copy of `plugins/core-brain/config.json`.

**The dream's model** is `dream.model` in the same file, and **a blank entry (`{}`) means the
OpenCode default** (USER, 2026-11-22): the dream session is created without a model and inherits the
default agent's. That is what this repository ships; an install that wants a specific model fills
`providerID`, `id` and optionally `variant` (taulukko points it at `deepseek/deepseek-flash#low`).

#### The memory ceiling (`memoryMaxChars`)

One key governs how long a memory's text may be: **`memoryMaxChars` in `config.json` — 650 by
default**. It is enforced at every door that writes a memory (`store`, the dream pass and the
synthesis), and the refusal names the number and the key, so the writer summarises and sends again.
The same value travels in the dream's prompt (`{{max}}`), so a union is written inside the ceiling
instead of being refused after the fact. Values below 50 are treated as a typo.

A memory above the ceiling that predates the key is not rewritten: it is **retired** (`retired_at`)
and moves to the history with the next dream pass — the text is kept, never cut.

#### The synthesis band (`synthesisMinCosine`, `synthesisWindowHours`)

Two memories that say the same thing in other words are united by a writer — one union per night —
when their cosine sits between **`synthesisMinCosine`** and the mechanical union at 0.97. The floor
is **0.90 by default, the same for every install**: the same fact written in Portuguese and in
English lands near 0.90, and a floor of 0.95 leaves those twins apart. A pair below the floor may
share a style and say different things.

**`synthesisWindowHours`** (48 by default) keeps the election linear as the base grows: only **one
side** of the pair must be younger than the window, so a new memory still finds an old duplicate;
`0` reads the whole living base. The night takes the highest cosine — one group — and `--limit N` is
a deliberate pen, never the rule.

#### Every key in `config.json`

| key | default | what it does |
|---|---|---|
| `memoryMaxChars` | `650` | ceiling for one memory's text — `store`, the dream pass and the synthesis all refuse above it |
| `labs` | `false` | master switch for the features still on trial (see [Labs](#labs--features-on-trial-off-by-default)) |
| `passiveSkillMinSimilarity` | `0.7` | Labs: the similarity a skill must reach for the passive search to suggest it |
| `dreams` | `false` | master switch for the dream pass (experimental, spends tokens) |
| `dreamPerDay` | `1` | how many dream passes a day; `0` = never automatic |
| `dreamIdleHours` | `4` | hours of rest before an automatic pass |
| `dreamEpisodesPerPass` | `5` | how many episodes one pass may read; `0` = no ceiling |
| `dream.model` | `{}` | model for the dream's session; `{}` = the OpenCode default |
| `synthesisMinCosine` | `0.9` | floor of the synthesis band; 0.97 and above is the mechanical union |
| `synthesisWindowHours` | `48` | only **one side** of a pair must be younger than this; `0` = the whole living base |
| `embedModel` | `multilingual-minilm` | the local encoder behind the vector leg (see below) |
| `memoriesPerContext` | `5` | how many memories the automatic block carries per half |
| `memoryHalfLifeDays` | `30` | a query recall halves a memory's weight for every N days since it last changed or was marked useful (`feedback useful` makes it current again); `0` turns the discount off |
| `memoryMaxIdleDays` | `180` | a memory nobody changed nor marked useful for N days is retired and moved to the history (checked on `recall`, at most once an hour); `0` keeps every memory |
| `compactionLearnings` | `false` | whether a compaction stores the learnings it finds in the discarded messages; off unless literally `true` (the carried block is not affected) |
| `promptLearnings` | `false` | whether the USER's message stores the learnings it finds; off unless literally `true` |
| `agents[]` | — | one row per agent: `name`, `private`, `hasGlobalAccess`, `inject` |

**`embedModel`** is the local model that turns text into a vector (384 dimensions), and it is the
*meaning* leg of every search: `recall` compares the question's vector with the memories' vectors and
fuses that with the BM25 word search (RRF). **Changing it invalidates every stored vector** — the old
ones are not comparable with the new ones — so a change is always followed by a reindex of the whole
store.

**`agents[]`** is the policy of each agent in the store:

- `private: true` — that agent's own space is **closed to the others** (with `false` it can be read by
  them);
- `hasGlobalAccess: true` — it may read **and write** the shared global space;
- `inject: true` — it receives the automatic memory block at the start of a session (without it the
  agent still has `recall`).
- Absent keys take the defaults `private:false`, `hasGlobalAccess:true`, `inject:false`; a row with
  `private:false` **and** `hasGlobalAccess:false` is invalid and **aborts the engine** — it would have
  nowhere to read or write.

### Labs — features on trial, off by default

Some features are still being measured before they become part of the suite. They live behind one
switch, `"labs"` in the core-brain config (`~/.config/core-brain/config.json`), and run **only when it
is literally `true`**. The installer writes `"labs": false` when the key is missing and never turns it
on: a trial starts when someone switches it on, because the days before it are what the trial is
compared with. The switch is read on every use, so changing it needs no reinstall and no restart.

When a feature passes its trial it leaves Labs and runs always; the switch stays for the next one.

| feature | what it does | how it is measured |
|---|---|---|
| Passive skill search ([skill-gateway](#22-skill-gateway--skill-gateway)) | every USER message is compared by meaning with the skills' descriptions; the skills that fit (`passiveSkillMinSimilarity`, 0.7) are suggested to the agent without it asking, and skill-usage's 30-minute reminder stays quiet | `~/.config/core-brain/logs/skill-passive.jsonl` against `skill-search.jsonl` and `skill-load.jsonl` |

### 4. Agents — the OESC team

The suite also ships the **agent definitions** (`global/agents/`, one copy that
the installer writes for OpenCode and Claude Code) — the
team that develops this project and runs its delivery flows. `ORACLE` is the
**primary** agent; every other role is a **subagent**:

| Agent                            | What it is for                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORACLE`                         | Writing assistant + task orchestrator and delivery coordinator — owns the flow menu, coordinates the delivery, the single channel to the USER |
| `ARCHITECT`                      | Plans the task, produces the active spec, and validates final adherence                                                                       |
| `DEVELOPER`                      | Implements the task from the active spec and approved tests                                                                                   |
| `TESTER`                         | Defines automated validation for the task from the active spec                                                                                |
| `DOCUMENTATION_WRITER`           | Updates README, changelog, and documentation affected by the delivery                                                                         |
| `BRAIN_STORM_PERSONA_BAD_GUY`    | A New Brain Storm persona — the red-teamer who attacks assumptions and hunts failure modes                                                    |
| `BRAIN_STORM_PERSONA_MARKETER`   | A New Brain Storm persona — the marketer who sells value and defines the audience                                                             |
| `BRAIN_STORM_PERSONA_MINIMALIST` | A New Brain Storm persona — the UX minimalist who strips screens to the essentials                                                            |
| `BRAIN_STORM_PERSONA_NAME_MAKER` | A New Brain Storm persona — the identity poet who names and polishes every label                                                              |

Most roles have an **`_EXTENDED` twin**: a thin pointer that loads the same
definition at runtime and has **no fixed model** — it inherits the parent
session's model (for environments where the default model is not available).

The **flow helpers** (`global/helpers/`) carry the protocols: the ORACLE
loads the matching `METHODOLOGY_*` file when a methodology is chosen (Tico and
Teco Think, scrum team, ORACLE does it all, A New Brain Storm, Batman e Robin);
the `SUBAGENT-*` files carry the mandatory subagent rules (e.g. the ORACLE is the
single channel to the USER).

---

## For developers

Architecture, the memory design (tiers, consolidation, mental map), known risks, the
glossary of jargon and the SonarQube setup live in **[DEVELOPERS.md](DEVELOPERS.md)**.

Nothing there is required to install or use OESC.
