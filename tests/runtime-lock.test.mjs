// The embedding runtime is installed from a locked list: every package the installer downloads has a
// fixed version and an integrity hash, and the list always matches the version the plugin pins.
// Runs before every publish (prepublishOnly) and with `npm run test:installer`.
//   node --test tests/runtime-lock.test.mjs
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installRuntime, RUNTIME_LOCK_DIR, runtimePackage } from "../installer/runtime.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS = path.join(ROOT, "global", "opencode", "plugins");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

test("the locked list pins exactly the version the plugin asks for", () => {
  const { name, version } = runtimePackage(PLUGINS);
  const manifest = readJson(path.join(RUNTIME_LOCK_DIR, "package.json"));
  const lock = readJson(path.join(RUNTIME_LOCK_DIR, "package-lock.json"));
  assert.deepEqual(manifest.dependencies, { [name]: version }, "runtime-lock/package.json is stale: run node scripts/lock-runtime.mjs");
  assert.deepEqual(lock.packages[""].dependencies, { [name]: version }, "package-lock.json is stale: run node scripts/lock-runtime.mjs");
  assert.equal(lock.packages[`node_modules/${name}`]?.version, version, "the locked package is another version: run node scripts/lock-runtime.mjs");
});

test("every locked package comes from the npm registry with a sha512 integrity hash", () => {
  const lock = readJson(path.join(RUNTIME_LOCK_DIR, "package-lock.json"));
  const entries = Object.entries(lock.packages).filter(([key, entry]) => key !== "" && !entry.link);
  assert.ok(entries.length > 1, "the lock lists the runtime's dependencies too");
  for (const [key, entry] of entries) {
    assert.match(entry.resolved ?? "", /^https:\/\/registry\.npmjs\.org\//, `${key} has no registry address`);
    assert.match(entry.integrity ?? "", /^sha512-/, `${key} has no sha512 integrity`);
  }
});

test("the installer runs npm ci over the locked list, never a free npm install", () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "core-brain-runtime-lock."));
  const runtimeDir = path.join(scratch, "runtime");
  const record = path.join(scratch, "npm-call.txt");
  const fakeNpm = path.join(scratch, "npm");
  writeFileSync(fakeNpm, `#!/bin/sh\nprintf '%s\\n' "$@" > "${record}"\n`);
  chmodSync(fakeNpm, 0o755);
  const savedPath = process.env.PATH;
  process.env.PATH = `${scratch}${path.delimiter}${savedPath}`;
  try {
    installRuntime({ pluginsDir: PLUGINS, runtimeDir, dryRun: false });
    const args = readFileSync(record, "utf8").trim().split("\n");
    assert.equal(args[0], "ci");
    assert.ok(args.includes("--prefix") && args[args.indexOf("--prefix") + 1] === runtimeDir);
    assert.ok(!args.some((arg) => arg.includes("@huggingface/transformers")), "no package named on the command line");
    for (const file of ["package.json", "package-lock.json"]) {
      assert.ok(existsSync(path.join(runtimeDir, file)), `${file} copied into the runtime folder`);
      assert.equal(readFileSync(path.join(runtimeDir, file), "utf8"), readFileSync(path.join(RUNTIME_LOCK_DIR, file), "utf8"));
    }
  } finally {
    process.env.PATH = savedPath;
    rmSync(scratch, { recursive: true, force: true });
  }
});

// The locked list may be published only after an audit of that exact list (USER, 2026-12-30).
const { auditStatus, recordAudit } = await import("../scripts/runtime-audit.mjs");

test("the published locked list carries an audit of that exact list, with nothing blocking", () => {
  const status = auditStatus(RUNTIME_LOCK_DIR);
  assert.equal(status.ok, true, status.reason);
});

test("an audit counts only for the exact list, with the dependency check, complete, and with nothing high or critical", () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "core-brain-runtime-audit."));
  const report = (overrides) => {
    const file = path.join(scratch, "final.json");
    writeFileSync(file, JSON.stringify({ version: 1, status: "complete", commit: "abc", gaps: [], findings: [],
      steps: { dependency_check: true, passes: ["advisories"] }, ...overrides }));
    return file;
  };
  try {
    writeFileSync(path.join(scratch, "package-lock.json"), '{"lockfileVersion":3}\n');
    assert.match(auditStatus(scratch).reason, /no audit/);
    recordAudit(scratch, report({}));
    assert.equal(auditStatus(scratch).ok, true);
    writeFileSync(path.join(scratch, "package-lock.json"), '{"lockfileVersion":3,"changed":true}\n');
    assert.match(auditStatus(scratch).reason, /changed since its audit/);
    recordAudit(scratch, report({ findings: [{ id: "u1", severity: "high", title: "postinstall runs fetched code" }, { id: "u2", severity: "low", title: "noise" }] }));
    assert.match(auditStatus(scratch).reason, /1 high or critical finding/);
    recordAudit(scratch, report({ status: "incomplete", gaps: ["dependency check read no package"] }));
    assert.match(auditStatus(scratch).reason, /incomplete \(1 gap/);
    assert.throws(() => recordAudit(scratch, report({ steps: { dependency_check: false, passes: [] } })), /did not run the dependency check/);
    writeFileSync(path.join(scratch, "final.json"), '{"findings":[]}');
    assert.throws(() => recordAudit(scratch, path.join(scratch, "final.json")), /neither a deps.json nor a final.json/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the dependency check alone is enough when no advisory of a production dependency at medium or above counts", () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "core-brain-runtime-audit."));
  const lockFile = "global/opencode/plugins/core-brain/runtime-lock/package-lock.json";
  const deps = (overrides) => {
    const file = path.join(scratch, "deps.json");
    writeFileSync(file, JSON.stringify({ version: 1, lockfiles: [{ file: lockFile, packages: 69 }], packages: [], advisories: [], errors: [], ...overrides }));
    return file;
  };
  try {
    writeFileSync(path.join(scratch, "package-lock.json"), '{"lockfileVersion":3}\n');
    recordAudit(scratch, deps({ advisories: [{ id: "GHSA-dev", package: "tool", version: "1.0.0", dev: true, severity: "HIGH" }, { id: "GHSA-low", package: "long", version: "5.0.0", dev: false, severity: "LOW" }] }));
    assert.equal(auditStatus(scratch).ok, true);
    assert.throws(() => recordAudit(scratch, deps({ advisories: [{ id: "GHSA-x", package: "onnxruntime-node", version: "1.0.0", dev: false, severity: "MODERATE" }] })), /1 advisory\(ies\).*onnxruntime-node@1.0.0.*unit review/);
    assert.throws(() => recordAudit(scratch, deps({ advisories: null })), /without --advisories/);
    assert.throws(() => recordAudit(scratch, deps({ lockfiles: [] })), /did not read .*runtime-lock\/package-lock.json/);
    assert.throws(() => recordAudit(scratch, deps({ errors: ["advisories: fetch failed"] })), /reported errors/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
