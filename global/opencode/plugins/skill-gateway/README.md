# skill-gateway

An index of **your own** skills, built and kept current on this machine, so an agent can **ask** which
skill fits a task instead of receiving every skill's description in its context.

Why it exists (USER, 2026-12-11): every installed skill's description is injected into **every** agent's
context, whatever the task. Past fifty skills that is a tax on all of them. The alternative others use —
hiding skills from the list — breaks the dispatches whose brief names a skill. This does the opposite of
hiding: it keeps everything available and makes it **findable**.

Nothing leaves the machine: it reads skill folders, writes one JSON file, and talks to no one.

## What it does

| Piece | Job |
|---|---|
| `skill-gateway.mts` | the commands: `build`, `search`, `list`, `show`, `where` |
| `config.json` | where to look, and how often |
| `crontab` (another plugin) | keeps it current: one `type: "script"` schedule runs `build` on the rhythm |

**No timer lives here.** The rhythm belongs to the `crontab` plugin, which does one thing well (USER,
2026-12-12 — the Unix rule): every plugin that needs something done on a clock declares a schedule
there instead of carrying its own timer. The entry looks like this:

```json
{
  "id": "skills-index",
  "type": "script",
  "everySeconds": 30,
  "enabled": true,
  "command": "node skill-gateway.mts build",
  "cwd": "~/.config/opencode/plugins/skill-gateway",
  "timeoutSeconds": 45
}
```

A `script` schedule runs the command on this machine and opens **no session**: a rescan of a folder has
no business costing an agent. The index file is
`~/.config/core-brain/skills-index.json` (`$CORE_BRAIN_HOME/skills-index.json` when that variable is set),
next to the synonyms it learns, `skills-synonyms.json`: the hub serves every client, so its state lives in
the core-brain home, not in one client's folder.

## The three measurement logs (always on)

In `~/.config/core-brain/logs/`, one JSON line per event, written by every client (OpenCode, Claude
Code, Codex). A failed write never fails anything.

| file | one line per | fields |
|---|---|---|
| `messages.jsonl` | USER message | `at`, `client`, `session`, `subagent` (OpenCode, when another agent opened the session) — never the text |
| `skill-search.jsonl` | `skills_search` call | `at`, `client`, `session`, `query`, `hits` (id and points) |
| `skill-load.jsonl` | skill loaded, by any tool | `at`, `client`, `session`, `skill`, `via` (`skills_load`, `skill`, `Skill`), `found` |

`messages.jsonl` is the yardstick: a busier week has more searches and loads for no other reason, so
the other two are compared per message or per session (e.g. loads per 100 messages, share of sessions
with a load).

## Passive search: skills suggested without asking (Labs)

A **Labs** feature: it runs only when the core-brain config (`~/.config/core-brain/config.json`) has
`"labs": true`, and it is off by default (see the core-brain README, «Labs»). With Labs off nothing
below happens: no suggestion, no log, no vectors built.

Every USER message is compared, by meaning, with every skill's description, using core-brain's
multilingual model (`passive.mts`). When a skill is close enough (similarity at or above
`passiveSkillMinSimilarity` in the core-brain config, 0.7 when absent; at most three), the agent
receives, beside the message:

```
[skill-suggest] Skills that may fit this message (load one with skills_load if it does):
- review-animations — Reviews animation and motion code against a high craft bar …
Other skills can be found with skills_search.
```

With Labs on, this replaces skill-usage's 30-minute reminder, which stays quiet: the reminder comes
when a skill fits, not when the clock says so.

Nothing close enough means nothing is added. It reaches Claude Code and Codex through the
`UserPromptSubmit` hook the core-brain service already answers (`/hook/claude/memory`,
`/hook/codex/memory`), and OpenCode through the plugin's `prompt` and `context` hooks. The skills'
vectors are built when the service or plugin starts and rebuilt when the index changes; until they
exist, no suggestion is made. Each message looked at becomes one line in
`~/.config/core-brain/logs/skill-passive.jsonl`: time, client, session, the **whole message**, the
floor in force, and the **three closest skills** with their similarity and `suggested` (true when it
reached the floor). The skills below the floor are kept on purpose: reading the message beside them is
how the floor is checked (about 2.5 MB a week on the author's machine). A failure never touches the message: it only means no suggestion.

## Install

Two steps, both done by the installer: this folder is copied with the rest of `global/opencode/`, and
the `crontab` schedule above (shipped disabled, like every other schedule) is switched on in the
`crontab` config. Nothing to keep running by hand — the scheduler is already there.

`build` is idempotent and rewrites only when something changed, so a schedule that fires every 30
seconds costs a few milliseconds.

## Where it looks by default

`config.json`, `sources`, in order:

```json
{
  "sources": ["~/.config/core-brain/skills"],
  "intervalSeconds": 30
}
```

- **`sources`** — folders scanned in order; the **first** folder that has a skill with a given name wins,
  so a repository copy can shadow an installed one. `~` and `$HOME` are expanded.
- **`intervalSeconds`** — how often the watcher rescans. Default 30.

This repository ships the **default** above: the installed mirror only.

## Changing it — including sharing one skills folder between applications

A private overlay replaces `config.json` with the folders that machine really uses. The
`project-generator` repository does exactly that: its copy lists the `taulukko` and `core-brain` skill
trees, so the gateway reads the repositories themselves and nothing has to be installed into the home
for it to work.

To point it at a **shared** skills directory — one used by OpenCode, Codex and anything else — list that
directory:

```json
{
  "sources": ["~/.config/skills", "~/.config/core-brain/skills"],
  "intervalSeconds": 30
}
```

Then keep each application's own skills folder pointing at the same place (a symlink is enough). Because
the gateway only reads what the configuration says, one folder serves every application, and a skill
added there appears in the index within `intervalSeconds` with no restart.

## Commands

```bash
node skill-gateway.mts where          # which folders it reads, and which of them exist
node skill-gateway.mts build          # rebuild the index now
node skill-gateway.mts search "pdf"   # the skills that answer a need, best first
node skill-gateway.mts list           # every indexed skill: name and description
node skill-gateway.mts show pdf       # the path and the first lines of one skill
```

`search` scores by meaning without a model:

- the query is **folded** first — lowercase, accents off, common English endings off — so `Resizing`
  and `resize` are the same word;
- the whole query as a phrase counts most, a term in the skill **name** next, a term in its
  **description** after that;
- a word that is **close** to one in a skill counts a little (trigrams, so a letter slip still lands);
- **synonyms** extend the reach: `build` reads the system thesaurus (`/usr/share/mythes/th_en_US_v2.dat`
  when present) and keeps only the bridges to words the skills actually use. No thesaurus installed =
  less reach, nothing broken.

**Write the query in English.** The skill descriptions are written in English by the agent that authors
them, and the search is built for English words; a Portuguese question matches less, not because the
gateway refuses it but because the two vocabularies do not overlap. An agent that queries in English
finds what it needs.

### Synonyms: what is used, and what is not

The synonym list is **not** shipped. It is derived at `build` time from the machine's own thesaurus —
public, already installed, and never a dependency: the plugin reads it if it exists and writes
`skills-synonyms.json` beside the index. Shipping a dictionary would fix the language of every install
to ours and add a licence to honour; deriving it keeps the plugin language-neutral and tiny.

## What a skill needs to be indexed

A folder with a `SKILL.md` inside. The gateway reads `name:` and `description:` from the YAML front
matter, including the `>-` block form; without front matter it uses the first long line of prose, so a
skill is never silently invisible.

**Descriptions are written in English** by the agent that authors a skill, and the search expects an
English query. That is the contract, not an accident: one language on both sides is what makes the
match work without a bilingual dictionary.

## The skill-search gate: measure before and after every change

A change to the search (word weight, ranking), to the training (steps, passes) or to the SKILL.md
description standard can make the right skill come later, and every unit test can still pass. So the
quality is measured, not assumed:

```bash
node global/opencode/plugins/skill-gateway/measure/measure.mts            # the gate
node global/opencode/plugins/skill-gateway/measure/measure.mts --misses   # and which questions missed
```

| Piece | Job |
|---|---|
| `measure/measure.mts` | indexes **only core-brain's own skills** (`global/skills`) into a throwaway hub, trains them from zero on their `search-questions.txt` with the recipe in `skill-vectors.mts`, asks the questions and compares with the baseline |
| `measure/questions.tsv` | the test questions, which the training never sees: `expected-skill <TAB> kind <TAB> question`; kind `near` uses the description's own words, `para` says the same thing in other words |
| `measure/baseline.json` | the figures to keep: first place and top three, overall and per kind |

The same skills and questions give the same figures on every machine, so the rule is simple: **no
figure may fall below `baseline.json`** — the gate fails and names the figure that fell. When a change
makes the search better, `--save` raises the baseline to the new figures, and from then on that is the
floor; the baseline only goes up. `check.sh` runs the gate. Without the meaning model installed the gate
says SKIP and passes.

It never touches the installed `skills.db`. The USER's own skills are not in it: a developer who wants to
measure a private collection keeps those questions and numbers in a private repository.

When a skill is added to `global/skills`, add questions for it to `questions.tsv` (never the lines of its
`search-questions.txt`) and run `--save`: the figures change because the test changed, not the search.

## A new install starts trained: the seed

`seed/skills.db` holds core-brain's own skills already embedded and trained from zero on their
`search-questions.txt`. When the hub has no `skills.db` yet — a new install — the first search copies the
seed in, so core-brain's skills are found well from the first question and only the USER's own skills
are embedded and trained on that machine. A hub that already has a `skills.db` is never replaced: what its
USER trained is kept.

`npm run build` rebuilds the seed (`seed/build-seed.mts`, the same from-zero training the gate uses); without
the meaning model the old seed is kept. A seed made with another model or another training recipe is not
reused as it is: the skills are embedded or trained again, as for any change.

## Who sees which skill

A skill passes two gates before the search shows it or `skills_load` answers for it:

1. **OpenCode's permissions.** The calling agent's rules, then its session's, for `action: "skill"` —
   the same rules the `skill` tool enforces, read on every call. A skill they **deny** is hidden:
   `skills_search` leaves it out (before the limit, so it never costs a visible skill its place) and
   `skills_load` answers as if it did not exist, without its path. A skill whose rule is `ask` stays
   visible, because it can be approved. If the rules cannot be read, this gate is skipped and the reason
   logged; the `skill` tool still refuses the load.
2. **The plugin's own focus list** (below): it narrows what an agent is pointed at. It is focus, not a
   lock — blocking is the permission above, and it belongs to the USER.

Per-skill agent lists are **in the plugin's `config.json`** today (`skills.<id>.agents`). When the
framework grows its single configuration file, that block moves there; the shape does not change.

## Other CLIs: the same skills over MCP

`tools.mts` holds the three tools as plain functions, and the core-brain MCP server
(`../core-brain/mcp/http.mts`, `http://127.0.0.1:7130/mcp`) offers them to any client that speaks MCP.
Claude Code gets it from `global/claude/install-global.sh`, which also installs the server as a service.

- **Same index, same config.** The server rebuilds the index when a search finds it older than
  `intervalSeconds`, so it stays current with OpenCode closed.
- **`skills_load` returns the whole skill** there, because those clients cannot load it by name.
- **A skill with an `agents` list is hidden**, because a generic client does not say who is calling.
