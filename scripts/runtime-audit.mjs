// The audit record of the runtime's locked list (skill core-brain-dependency-audit). Record either the dependency
// check of the security-audit skill, when it finds no advisory that counts, or the final report of a unit review
// with that check, when it does:
//   node scripts/runtime-audit.mjs record <audit dir>/deps/deps.json
//   node scripts/runtime-audit.mjs record <audit dir>/final.json
// tests/runtime-lock.test.mjs (run by prepublishOnly) refuses to publish a list without a record of that
// exact list, an incomplete audit, or a high or critical finding.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const AUDIT_FILE = "AUDIT.json";
const BLOCKING = new Set(["critical", "high"]);

const lockHash = (lockDir) => createHash("sha256").update(readFileSync(path.join(lockDir, "package-lock.json"))).digest("hex");

const LOCK_FILE = "global/opencode/plugins/core-brain/runtime-lock/package-lock.json";

/** The advisories that the skill's reachability step takes by default: production dependencies, medium or above. */
const counts = (advisory) => !advisory.dev && String(advisory.severity ?? "").toUpperCase() !== "LOW";

/** The record of a dependency check (deps/scan-deps.cjs deps.json); refused when an advisory needs the unit review. */
function fromDependencyCheck(report) {
  if (!Array.isArray(report.advisories)) throw new Error("the dependency check ran without --advisories (or OSV did not answer): no advisory was checked");
  if (report.errors?.length) throw new Error(`the dependency check reported errors: ${report.errors.join("; ")}`);
  const lock = (report.lockfiles ?? []).find((entry) => entry.file === LOCK_FILE);
  if (!lock || lock.error) throw new Error(`the dependency check did not read ${LOCK_FILE}: commit it, then run the check again`);
  const relevant = report.advisories.filter(counts);
  if (relevant.length) throw new Error(`${relevant.length} advisory(ies) of production dependencies at medium or above (${[...new Set(relevant.map((a) => `${a.package}@${a.version}`))].join(", ")}): run the unit review with the reachability step, then record its final.json`);
  return { auditor: "security-audit skill, dependency check (deps/scan-deps.cjs)", status: "complete", gaps: [], findings: [], advisories: report.advisories.length };
}

/** The record of a unit review with the dependency check (unit-review/final-report.cjs final.json). */
function fromFinalReport(report) {
  if (!report.steps.dependency_check) throw new Error("the audit did not run the dependency check: see UNIT-REVIEW.md, Dependency check");
  return { auditor: "security-audit skill, unit review with dependency check", commit: report.commit ?? null, status: report.status, gaps: report.gaps ?? [], findings: report.findings };
}

/** Writes the audit record of the list in `lockDir` from a deps.json or a final.json of the security-audit skill. */
export function recordAudit(lockDir, reportFile, { now = new Date() } = {}) {
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  let source;
  if (report.steps && Array.isArray(report.findings)) source = fromFinalReport(report);
  else if (Array.isArray(report.packages) && "advisories" in report) source = fromDependencyCheck(report);
  else throw new Error(`${reportFile} is neither a deps.json nor a final.json of the security-audit skill`);
  const { findings, ...rest } = source;
  const record = {
    lockSha256: lockHash(lockDir),
    auditedAt: now.toISOString(),
    ...rest,
    blocking: findings.filter((finding) => BLOCKING.has(finding.severity)).length,
    titles: findings.map((finding) => `${finding.severity}: ${finding.title}`),
  };
  writeFileSync(path.join(lockDir, AUDIT_FILE), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** Whether the list in `lockDir` may be published: `{ ok, reason }`. */
export function auditStatus(lockDir) {
  const file = path.join(lockDir, AUDIT_FILE);
  const rerun = "follow the core-brain-dependency-audit skill, then node scripts/runtime-audit.mjs record <audit dir>/deps/deps.json (or final.json)";
  if (!existsSync(file)) return { ok: false, reason: `the locked list has no audit: ${rerun}` };
  const record = JSON.parse(readFileSync(file, "utf8"));
  if (record.lockSha256 !== lockHash(lockDir)) return { ok: false, reason: `the locked list changed since its audit: ${rerun}` };
  if (record.status !== "complete") return { ok: false, reason: `the audit is incomplete (${record.gaps.length} gap(s)): close them, then audit again` };
  if (record.blocking > 0) return { ok: false, reason: `the audit has ${record.blocking} high or critical finding(s): fix them, then audit again` };
  return { ok: true, reason: `audited ${record.auditedAt}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, finalFile] = process.argv.slice(2);
  const lockDir = path.join(ROOT, "global", "opencode", "plugins", "core-brain", "runtime-lock");
  if (command === "record" && finalFile) {
    console.log(JSON.stringify(recordAudit(lockDir, path.resolve(finalFile)), null, 2));
  } else if (command === "status") {
    const status = auditStatus(lockDir);
    console.log(status.reason);
    process.exit(status.ok ? 0 : 1);
  } else {
    console.error("usage: node scripts/runtime-audit.mjs record <deps.json | final.json> | status");
    process.exit(2);
  }
}
