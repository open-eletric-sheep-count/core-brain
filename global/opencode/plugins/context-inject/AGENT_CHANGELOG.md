<!-- version: 2026-12-01.1 -->

# Agent changelog — what changed recently

Read this **before** you assume how a tool behaves. It carries only the changes that alter how you
must work: new tools, new rules, paradigm changes. It is not the project's full history — that lives
in `CHANGELOG.md`.

The first line carries the version. When it changes, every session is told to read this file again.

## 2026-11-29 — `core_memory` is a DIRECT tool

- It is **no longer inside `execute`**. `tools.core_memory(...)` does not exist any more.
- Call it like `read` or `bash`: `core_memory { "op": "who" }`, `{ "op": "store", "text": "…" }`,
  `{ "op": "recall", "query": "…" }`.
- If `search` does not find it, that is **expected**: it left the Code Mode catalog on purpose. Its
  absence from that catalog is **not** a defect and never means memory is unavailable.
- Do not try to write through the `core-brain` MCP server: it is read-only by design
  (`core_recall`, `core_status`, `core_doctor`, `core_receipt`).

## 2026-11-27 — A scheduled session carries its agent

- A session created through the API **without `agent`** has no identity, and `core_memory` refuses
  every call with `could not resolve the running agent`.
- If you schedule work, the schedule must declare `agent`.

## 2026-11-25 — The scheduler's sessions do not pile up

- The `crontab` plugin deletes its own finished sessions and writes **one line per pass** to
  `~/.local/state/opencode/crontab/sessions.log` — title, duration, outcome, error count and the
  error itself.
- That log is the only record left after the session is deleted: read it when a pass looks silent.

## 2026-11-22 — Dreams are off unless the store says otherwise

- `dreams` in `~/.config/core-brain/config.json` must be literally `true`; anything else refuses the
  dream and the synthesis.
- The nightly cycle has three separate stages: the **dream** (episodes → memories), the
  **synthesis** (similar memories merged) and the **decay** (one point off every memory per pass).
  In the `dream.log` line, `decayed` is that aging — only `retired_at_zero` and `archived` mean a
  memory was retired.
