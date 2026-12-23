// The crontab tools of the service, on a disposable home: read-only without a file of the install's own,
// then create / list / update / run / delete on that file, as an agent would call them.
//   node --test mcp/test/crontab-tools.selftest.mts
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "core-brain-crontab-tools."));
process.env.HOME = home;
const coreBrain = join(home, "core-brain");
mkdirSync(coreBrain);
process.env.CORE_BRAIN_HOME = coreBrain;
delete process.env.CRONTAB_CONFIG;
const fakeClaude = join(home, "claude");
writeFileSync(fakeClaude, `#!/bin/sh\necho ran >> "${join(home, "runs.txt")}"\n`);
chmodSync(fakeClaude, 0o755);
process.env.CRONTAB_CLAUDE_BIN = fakeClaude;
const own = join(home, "taulukko-crontab.json");

const { callCrontabTool } = await import("../crontab-tools.mts");
test.after(() => rmSync(home, { recursive: true, force: true }));

test("without a file of the install's own, the tools list but refuse to change", async () => {
  writeFileSync(join(coreBrain, "config.json"), JSON.stringify({}));
  assert.match(await callCrontabTool("crontab_list", {}) ?? "", /read-only/);
  assert.match(await callCrontabTool("crontab_create", { cron: "7 * * * *", prompt: "hi" }) ?? "", /^ERROR: the schedules are read-only/);
  assert.equal(await callCrontabTool("skills_search", {}), null);
});

test("with one, an agent creates, lists, updates, runs and deletes a schedule", async () => {
  writeFileSync(join(coreBrain, "config.json"), JSON.stringify({ crontab: { configFile: own } }));
  assert.match(await callCrontabTool("crontab_create", { cron: "61 * * * *", prompt: "hi" }) ?? "", /not a 5-field cron/);
  assert.match(await callCrontabTool("crontab_create", { id: "nightly", cron: "17 3 * * *", prompt: "dream", client: "claude", agent: "ORACLE" }) ?? "", /created "nightly", next run/);
  assert.match(await callCrontabTool("crontab_create", { id: "nightly", cron: "17 3 * * *", prompt: "again" }) ?? "", /already exists/);
  const listed = await callCrontabTool("crontab_list", {}) ?? "";
  assert.match(listed, /nightly · cron "17 3 \* \* \*" · on · client claude · agent ORACLE · next .* · never ran/);
  assert.match(await callCrontabTool("crontab_update", { id: "nightly", cron: "5 4 * * *" }) ?? "", /updated "nightly": cron/);
  assert.equal(JSON.parse(readFileSync(own, "utf8")).schedules[0].cron, "5 4 * * *");
  assert.match(await callCrontabTool("crontab_run", { id: "nightly" }) ?? "", /ran "nightly"/);
  assert.equal(readFileSync(join(home, "runs.txt"), "utf8"), "ran\n");
  assert.match(await callCrontabTool("crontab_list", {}) ?? "", /last 20/);
  assert.match(await callCrontabTool("crontab_delete", { id: "nightly" }) ?? "", /deleted "nightly"/);
  assert.deepEqual(JSON.parse(readFileSync(own, "utf8")).schedules, []);
  assert.match(await callCrontabTool("crontab_delete", { id: "nightly" }) ?? "", /no schedule "nightly"/);
  assert.match(await callCrontabTool("crontab_help", {}) ?? "", /CronCreate/);
});
