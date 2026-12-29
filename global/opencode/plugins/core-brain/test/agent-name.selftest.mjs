// test/agent-name.selftest.mjs — an agent name is one folder name, never a path.
// Audit 2026-12-27 (hardening): a name with `../` made the store create memory.db outside the data root.

import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFixtureEmbedder, FIXTURE_DIR } from "./fixtures/embedder.mjs";

const BASE = mkdtempSync(join(tmpdir(), "corebrain-agent-name-"));
const ROOT = join(BASE, "root");
mkdirSync(ROOT);
mkdirSync(join(BASE, "outside"));
process.env.CORE_BRAIN_HOME = ROOT;

const { createEngine } = await import("../store.ts");
const engine = createEngine({ embedder: createFixtureEmbedder({ dir: FIXTURE_DIR }) });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
};

for (const name of ["../../outside", "a/b", "..", "a\\b"]) {
  const outcome = await engine.invoke(name, { op: "store", text: "a memory", scope: "private" }).then(
    () => "accepted",
    (error) => String(error?.message ?? error),
  );
  check(`the name "${name}" is refused`, /agent name/.test(outcome), outcome);
}
check("nothing is written outside the data root", !existsSync(join(BASE, "outside", "memory.db")) && !existsSync(join(BASE, "outside", "memories.json")), "a file appeared");
const ok = await engine.invoke("CB_ALPHA", { op: "who" }).then(() => true, () => false);
check("a plain name still works", ok, "who failed");

rmSync(BASE, { recursive: true, force: true });
console.log(failures === 0 ? "RESULT PASS" : `RESULT FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
