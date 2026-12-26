# skill-gateway — changelog

A change here is a change in what an agent can call. The agent-relevant part of each change is also
added to `global/opencode/changelogs.d/core-brain.changelog-feed.json`, the feed the `changelog` plugin delivers to sessions.

## Unreleased — 2026-12-24

- The index and the synonyms moved from `~/.local/state/opencode/` to the core-brain home,
  `~/.config/core-brain/` (`$CORE_BRAIN_HOME` when set): the hub serves every client. `skill-gateway.mts`
  exports `INDEX_FILE`, the one place the path is defined; `tools.mts`, `index.ts` and `skill-usage/report.mjs`
  read it from there. The first `build` after the update writes the new file; the old one is no longer read.

## 1.0.0 — 2026-12-12

First version, and the first tool registration in this house.

**Tools added** (they did not exist before, so nothing breaks):

- `skills_search { query, limit? }` — the skills that fit a task, best first. Each hit carries the
  **name**, the **description** of what it does (the same description the skill list used to hand over,
  now only for the ones that fit) and the **path** of its `SKILL.md`.
- `skills_load { skill }` — the path and opening of one skill; the `skill` tool still loads the body.
- `skills_help { topic? }` — the usage text, or the detail of one topic (`skills_search`,
  `skills_load`, `index`).

**Why:** every skill's description is injected into every agent's context, whatever the task. Past fifty
skills that is a tax on all of them, and hiding skills breaks the dispatches whose brief names one. So
the gateway lets an agent **ask** instead, and answers with the few that fit.

**Behaviour worth knowing:**

- The query is written in **English** — descriptions are English, and the search is built for English
  words.
- The index is refreshed by the **crontab** plugin (a `type: "script"` schedule, every 30 seconds); no
  watcher lives in this plugin.
- Nothing leaves the machine, and the index is derived, never shipped.

**Proven:** with the plugin installed and the host restarted at 13:02, the three tools appeared in a live
session's catalogue, and the first calls answered: `skills_search { query: "resize image", limit: 3 }`
returned `image-resize` first (score 18) with its path, and `skills_help { topic: "skills_search" }`
returned the topic text. The registration path (`ctx.tool.transform(editor => editor.add(...))`) works
in this house — this file is the evidence.
