---
name: core-brain-dependency-audit
description: "Audits core-brain's own code and the libraries of its runtime lock before an npm publish, with the security-audit skill and a fixed limit: a known defect of a library counts only when core-brain's code reaches it. Use when npm publish of @oesc/core-brain is refused with «the locked list has no audit» or «changed since its audit», after npm run lock:runtime changes runtime-lock/package-lock.json, or when the USER asks to audit core-brain's dependencies before a release."
---

# Audit core-brain before a publish

`npm publish` runs `tests/runtime-lock.test.mjs`, which refuses the package until
`global/opencode/plugins/core-brain/runtime-lock/AUDIT.json` records an audit of the exact
`package-lock.json` there. This skill says how to produce that record. The audit itself is the
`security-audit` skill (Cloudflare's, unchanged): load it with `skills_load` and follow it; this file
only sets what to run and what to leave out.

## What to run

Use **only the dependency part** of `security-audit` (`UNIT-REVIEW.md`, `Dependency check`). Never start
its unit review, diff review or six-phase audit: the USER calls that skill directly when needed.

1. **Commit the lock first.** The check reads only lockfiles that git tracks. If
   `runtime-lock/package-lock.json` is not committed, ask the USER to commit it; agents never commit.
2. **Run the check, without agents.** From the repository root, with an audit directory that git
   ignores (`docs/temp/security-audit/<date>`):
   `node global/skills/security-audit/deps/scan-deps.cjs --repo . --out <audit dir>/deps --advisories`.
   Without `--yes` it sends nothing and prints how many package names it would send to which host: show
   that to the USER, and run it again with `--yes` only when the USER approves.
3. **Record it:** `node scripts/runtime-audit.mjs record <audit dir>/deps/deps.json`. The record is
   accepted when no advisory counts (an advisory counts when it is of a production dependency at
   severity medium or above, or with no severity: the skill's own default). Done: tell the USER the
   number of packages checked and of advisories left out, and stop.
4. **If an advisory counts,** the record names the packages and refuses. Stop there: report the packages,
   versions, advisory ids and fixed versions to the USER. Do not start the unit review yourself: the USER
   calls the `security-audit` skill directly when that decision is needed. When that audit is done, its
   `final.json` is recorded the same way: `node scripts/runtime-audit.mjs record <audit dir>/final.json`.
5. `node scripts/runtime-audit.mjs status` says whether the publish is now allowed.

## The limit — what NOT to do

- Do not audit the libraries themselves. A library advisory counts only when the reachability step finds
  a path from input that a less-trusted party controls to the affected code; the others are `no-defect`.
- Keep the defaults of the dependency check: production dependencies, severity `medium` or above. Never
  pass `--all-advisories` unless the USER asks.
- Read library source only when an unresolved item needs it, as the skill allows (at most 5 packages,
  each fetch approved by the USER).
- No unit review, six-phase audit or other pass of `security-audit` from this skill: they cost hours,
  and the USER calls that skill directly when needed.
- Never edit `AUDIT.json` by hand, and never change the files of `global/skills/security-audit/`
  (to update it, follow its `LICENSE-NOTES.md`).
- Never refresh the NVD feeds in `security-audit/data/` without the USER's OK (`data/README.md`).

## What blocks the publish

The record is refused or blocks when: the check ran without `--advisories`, reported errors or did not
read the lock; an advisory counts and no unit review decided it; the audit did not run the dependency check; the final report is
`incomplete` (it names gaps, for example a lockfile the check could not read or no network); a finding
of severity `high` or `critical` remains; or the lock changed after the audit. Fix the cause and audit
again; the incremental audit keeps this cheap.
