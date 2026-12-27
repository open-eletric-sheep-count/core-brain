---
name: telescope
description: "Researches a subject end-to-end at a declared level (academic or technical) and produces one dated, confidence-scored Markdown report. Not for quick lookups, email, or scheduling. Use when the USER (via ORACLE) asks to research, verify, or get a verified overview of a subject."
---

# telescope

Research a subject end-to-end and deliver ONE verified, confidence-scored Markdown report.

## When to use

- ORACLE delegates a fully qualified subject for research / verification / summary.
- The subject is a topic, technology, library, framework, product, company, event, or person.
- Do NOT use for: single-fact quick lookups (answer directly), email or scheduling (other skills), code work.

## Execution contract

1. **Autonomous.** Once execution starts, do not stop to ask questions. No mid-run questions, no scope invention — research only the given subject; adjacent systems belong to the Ecosystem section.
2. **Subject ambiguous at start** (before any research work): do NOT proceed, do NOT ask the USER. Return exactly:
   `BLOCKED: ambiguous subject — <one specific question>`
3. **Level missing at start** (neither `academic` nor `technical` declared): do NOT proceed, do NOT ask the USER. Return exactly:
   `BLOCKED: level needed — academic or technical?`
4. **No source reachable** (RivalSearch down AND declared native fallback failing): do NOT invent. Return exactly:
   `BLOCKED: no sources reachable — <error summary>`

## Level (academic | technical)

Every run is at exactly one level. Both levels consult references and opinions — only the weighting of authority signals differs. The level is stated in the executive summary and in the chat stub.

| Aspect | `academic` | `technical` |
|---|---|---|
| Strongest authority | prominent journals, peer review, citation trail | official docs, GitHub, Stack Overflow votes, Reddit/HN, reviews, benchmarks |
| Decisive confidence input | peer-review status, publication venue | comment quality, stars, community votes |
| Fan-out tilt | `scientific_research` + academic web first | GitHub + social + official docs first |

`primary/authoritative` in the verification rubric is relative to the run's level: at `academic` — peer-reviewed / published in a prominent venue; at `technical` — official docs or high-signal community consensus (stars, votes, comment quality).

## Source policy

1. **Primary: RivalSearch MCP** — fan out across web, news, social, academic, GitHub (`web_search`, `news_aggregation`, `social_search`, `scientific_research`, `github_search`, `research_topic`, `map_website`, `content_operations`). Record each result's `quality` block and aggregate `confidence`; they feed the confidence rubric.
2. **Library/framework subjects:** prefer current official docs (the Context7 MCP when it is available).
3. **USER-provided URL/PDF:** analyze via RivalSearch `document_analysis`.
4. **Fallback (declared):** native `websearch` / `webfetch` ONLY after ≥2 consecutive RivalSearch failures on the same query class. Declare every fallback use in the report (Sources table `note` or Conflicts & open questions): `native fallback used: <reason>`.

## Verification contract

- A key fact is **verified** only with **2+ independent agreeing sources**. Independent = different publishers/origins; republishing the same origin (mirror, syndication, aggregator) does NOT count.
- A fact with exactly one source carries the verbatim label **`single source`** (keep verbatim in every language) and confidence `low`.
- **Every fact and every section** carries confidence `high` / `medium` / `low`:
  - `high` — 2+ independent agreeing sources, at least one primary/authoritative **for the run's level**, no conflict.
  - `medium` — 2+ independent agreeing sources, none primary/authoritative.
  - `low` — single source (always labelled `single source`), or any fact involved in a conflict.
- **Conflicts & open questions is MANDATORY.** Conflicts on numbers, dates, or polarity: list BOTH values with their sources. If none: write "no conflicts detected" (in the report language).
- **No invention. No padding.** If sources are thin, declare it — a short section is a correct section.
- Numbers and dates: use the source's exact value; never average, round, or blend disagreeing values.

## Report structure (exactly 6 sections, this order)

1. **Executive summary** — 5–10 lines; opens with the run's level (`academic` / `technical`); the big picture.
2. **Verified key facts** — bullets; each fact carries confidence + source row reference; `single source` where applicable.
3. **Current state** — dated; state the as-of date of the research run.
4. **Ecosystem** — related systems, tools, competitors, dependencies.
5. **Conflicts & open questions** — mandatory; "no conflicts detected" allowed.
6. **Sources** — table: `# | URL | date | quality/confidence | note`.

**Language.** Report language = the language of the USER's request for this run. Section titles render in that language. Contract labels stay verbatim: `single source`, `high`, `medium`, `low`.

## Slug rule

1. Core noun phrase of the subject, max 5 words.
2. Lowercase; ASCII only (strip accents; non-Latin → short English rendering).
3. Spaces/separators → `-`; drop remaining punctuation.
4. Must match `[a-z0-9]+(-[a-z0-9]+)*`, 2–40 characters.

Examples: "Rust async ecosystem" → `rust-async` · "Crème brûlée history" → `creme-brulee-history` · "Steam" → `steam`.

## Output contract

- Write exactly ONE file: `docs/temp/telescope-<slug>.md` (active project working directory). Same slug → overwrite (newest run supersedes).
- Chat (via ORACLE) receives ONLY: a 3–5 line summary (subject · level · headline finding · overall confidence · conflicts yes/no) + the file path. The full report lives in the file, never in chat.

## Procedure

1. Subject fully qualified? No → `BLOCKED: ambiguous subject — <question>`.
2. Level declared? No → `BLOCKED: level needed — academic or technical?`.
3. Report language = USER request language.
4. Plan the fan-out per the source policy and the run's level (RivalSearch; Context7 for library/framework).
5. Execute; collect quality signals; retry transient failures up to 2×.
6. ≥2 consecutive RivalSearch failures on a query class → declared native fallback.
7. Verify facts per the verification contract (2+ independent, or `single source`); `primary/authoritative` per the run's level.
8. Compose the 6-section report (executive summary opens with the level); assign confidence per rubric; fill the Sources table.
9. Write `docs/temp/telescope-<slug>.md`.
10. Return: short summary (with level) + file path only.
