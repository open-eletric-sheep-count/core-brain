// changelog selftest — the feed rules and the plugin end to end with a fake context.
// Run: node test/changelog.selftest.mts   (from the plugin folder)
// Uses temp folders only (CHANGELOG_DIR / CHANGELOG_STATE_DIR); never the real home.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.dirname(here);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "changelog-selftest-"));
const feedDir = path.join(tmp, "changelogs.d");
const stateDir = path.join(tmp, "state");
fs.mkdirSync(feedDir, { recursive: true });
process.env.CHANGELOG_DIR = feedDir;
process.env.CHANGELOG_STATE_DIR = stateDir;

const feed = await import(path.join(pluginDir, "feed.mts"));
const plugin = (await import(path.join(pluginDir, "index.ts"))).default;

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
}

const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function jarvisFeed(extra = []) {
  return {
    source: "jarvis",
    title: "Jarvis",
    version: extra[0]?.version ?? `${daysAgo(4)}.1`,
    entries: [
      ...extra,
      {
        version: `${daysAgo(4)}.1`,
        date: daysAgo(4),
        title: "Temporário is now Transfer",
        changes: ["New tool names."],
        renamed: { voice_temporary_remove: "voice_transfer_remove", "/api/v1/temporary": "/api/v1/transfer" },
        breaking: true,
      },
      { version: `${daysAgo(20)}.1`, date: daysAgo(20), title: "Old news", changes: ["Something old."] },
      { version: "2026-01-01.1", date: "2026-01-01", title: "Ancient news", changes: ["Very old."] },
    ],
  };
}
const write = (name, value) => fs.writeFileSync(path.join(feedDir, name), JSON.stringify(value, null, 2));

// ---------------------------------------------------------------- 1. pure rules
check("1a valid feed has no problems", feed.validateFeed(jarvisFeed(), "jarvis").length === 0,
  feed.validateFeed(jarvisFeed(), "jarvis").join("; "));
{
  const bad = jarvisFeed();
  bad.entries = [bad.entries[1], bad.entries[0]];
  bad.version = bad.entries[0].version;
  check("1b entries out of order are refused", feed.validateFeed(bad, "jarvis").some((p) => p.includes("newest first")));
}
{
  const bad = jarvisFeed();
  bad.version = "2099-01-01.1";
  check("1c version must be the top entry's", feed.validateFeed(bad, "jarvis").some((p) => p.includes("top entry")));
}
check("1d source must match the file name", feed.validateFeed(jarvisFeed(), "other").some((p) => p.includes("file name")));
check("1e version format", feed.validateFeed({ ...jarvisFeed(), version: "v2026-12-10.1" }, "jarvis").some((p) => p.includes("YYYY-MM-DD.N")));
check("1f compareVersions orders by date then N",
  feed.compareVersions("2026-12-10.2", "2026-12-10.1") > 0 && feed.compareVersions("2026-12-09.9", "2026-12-10.1") < 0);
{
  const index = feed.renamedIndex([jarvisFeed()]);
  const hits = (t) => feed.findOldNames(t, index).map((h) => h.from).sort().join(",");
  check("1g old name found inside a longer tool name", hits("jarvis_voice_temporary_remove") === "voice_temporary_remove");
  check("1h old name found inside Code Mode code", hits('await tools.jarvis.voice_temporary_remove({ sessionId })') === "voice_temporary_remove");
  check("1i no match on a longer identifier", hits("voice_temporary_remove_all()") === "");
  check("1j route found after a port", hits("http://localhost:7123/api/v1/temporary") === "/api/v1/temporary");
  check("1k the new name does not trigger", hits("tools.jarvis.voice_transfer_remove()") === "");
}
{
  const { shown, hidden } = feed.pendingEntries(jarvisFeed(), { seenVersion: undefined, sinceDate: daysAgo(7), max: 5 });
  check("1l unseen session: only entries since the date", shown.length === 1 && hidden === 0);
  const later = feed.pendingEntries(jarvisFeed(), { seenVersion: `${daysAgo(20)}.1`, sinceDate: today, max: 5 });
  check("1m seen session: only entries newer than its version", later.shown.length === 1 && later.shown[0].title.startsWith("Temporário"));
  const capped = feed.pendingEntries(jarvisFeed(), { seenVersion: undefined, sinceDate: "2000-01-01", max: 2 });
  check("1n cap keeps the newest and counts the rest", capped.shown.length === 2 && capped.hidden === 1);
}

// ---------------------------------------------------------------- 2. plugin end to end
function fakeContext({ created, synthetic = true } = {}) {
  const delivered = [];
  const hooks = {};
  const tools = {};
  const ctx = {
    options: {},
    session: {
      hook: async (name, cb) => ((hooks[name] = cb), { dispose() {} }),
      get: async () => ({ data: { id: "x", time: { created: created ?? Date.now() } } }),
      ...(synthetic ? { synthetic: async ({ sessionID, text }) => delivered.push({ sessionID, text }) } : {}),
    },
    tool: {
      hook: async (name, cb) => ((hooks[name] = cb), { dispose() {} }),
      transform: async (editor) => editor({ add: (tool) => (tools[tool.name] = tool) }),
    },
  };
  return { ctx, delivered, hooks, tools };
}
const prompt = (hooks, sessionID, text = "hello") => hooks.prompt({ sessionID, prompt: { text } });

write("jarvis.changelog-feed.json", jarvisFeed());
write("broken.changelog-feed.json", { source: "broken", version: "nope", entries: [] });

// A file that is not named <source>.changelog-feed.json is not a feed (e.g. an old core-brain.json).
write("oldname.json", { ...jarvisFeed(), source: "oldname", title: "SHOULD NOT APPEAR" });
{
  const { ctx, delivered, hooks } = fakeContext({ created: Date.now() });
  await plugin.setup(ctx);
  await prompt(hooks, "ses_new");
  check("2a' a file without the .changelog-feed.json suffix is ignored", !delivered[0]?.text.includes("SHOULD NOT APPEAR"));
  check("2a new session gets the recent entry", delivered.length === 1 && delivered[0].text.includes("Temporário is now Transfer"),
    JSON.stringify(delivered));
  check("2b old entries are not dumped on a new session", !delivered[0]?.text.includes("Old news"));
  check("2c the notice names the rename", delivered[0]?.text.includes("renamed: voice_temporary_remove → voice_transfer_remove"));
  check("2d the broken feed is skipped, not fatal", !delivered[0]?.text.includes("broken"));
  await prompt(hooks, "ses_new");
  check("2e the same notice is not repeated", delivered.length === 1);
}
{
  const { ctx, delivered, hooks } = fakeContext({ created: Date.now() - 30 * 86_400_000 });
  await plugin.setup(ctx);
  await prompt(hooks, "ses_reopened");
  check("2f a session born weeks ago hears everything since its birth",
    delivered.length === 1 && delivered[0].text.includes("Old news") && !delivered[0].text.includes("Ancient news"));
}
{
  // Eight instances, one prompt: one notice.
  const instances = [];
  const delivered = [];
  for (let i = 0; i < 8; i++) {
    const f = fakeContext({ created: Date.now() });
    f.ctx.session.synthetic = async ({ sessionID, text }) => delivered.push({ sessionID, text });
    await plugin.setup(f.ctx);
    instances.push(f);
  }
  await Promise.all(instances.map((f) => prompt(f.hooks, "ses_many")));
  check("2g eight instances deliver once", delivered.length === 1, `delivered ${delivered.length}`);
}
{
  // A new entry on top reaches a session that already saw the previous version — only the new one.
  const { ctx, delivered, hooks } = fakeContext({ created: Date.now() });
  await plugin.setup(ctx);
  await prompt(hooks, "ses_follow");
  const before = delivered.length;
  write("jarvis.changelog-feed.json", jarvisFeed([{ version: `${today}.1`, date: today, title: "Brand new rule", changes: ["Do X."] }]));
  await prompt(hooks, "ses_follow");
  const last = delivered[delivered.length - 1]?.text ?? "";
  check("2h a bump reaches a running session with only the new entry",
    delivered.length === before + 1 && last.includes("Brand new rule") && !last.includes("Temporário is now"), last);
}
{
  // Old name used in Code Mode: one warning per session and name.
  const { ctx, delivered, hooks } = fakeContext();
  await plugin.setup(ctx);
  const call = { tool: "execute", sessionID: "ses_old", input: { code: "await tools.jarvis.voice_temporary_remove({ sessionId: 'x' })" } };
  await hooks["execute.before"](call);
  await hooks["execute.before"](call);
  check("2i old name warned once", delivered.length === 1 && delivered[0].text.includes("`voice_transfer_remove`"), JSON.stringify(delivered));
  await hooks["execute.before"]({ tool: "execute", sessionID: "ses_old", input: { code: "tools.jarvis.voice_transfer_remove()" } });
  check("2j the new name is not warned", delivered.length === 1);
}
{
  // Without synthetic messages the notice rides on the prompt text.
  const { ctx, hooks } = fakeContext({ synthetic: false });
  await plugin.setup(ctx);
  const event = { sessionID: "ses_nosyn", prompt: { text: "do it" } };
  await hooks.prompt(event);
  check("2k fallback prepends to the prompt", String(event.prompt.text).startsWith("[changelog]") && String(event.prompt.text).endsWith("do it"));
}
{
  const { ctx, tools } = fakeContext();
  await plugin.setup(ctx);
  const all = (await tools.changelog.execute({})).content;
  const one = (await tools.changelog.execute({ source: "jarvis", since: `${daysAgo(4)}.1` })).content;
  const help = (await tools.changelog_help.execute({})).content;
  check("2l tool lists every entry", all.includes("Ancient news") && all.includes("Brand new rule"));
  check("2m tool filters by since", one.includes("Brand new rule") && !one.includes("Temporário is now"));
  check("2n help is short and has topics", help.includes("help delivery") && help.split("\n").length < 20);
  check("2o tool descriptions point at help", tools.changelog.description.includes("changelog_help"));
}
{
  // The CLI validator agrees with the plugin.
  let out = "";
  let code = 0;
  try {
    out = execFileSync(process.execPath, [path.join(pluginDir, "changelog.mts"), "check", feedDir], { encoding: "utf8" });
  } catch (error) {
    out = String(error.stdout);
    code = error.status;
  }
  check("2p CLI check fails on the broken feed and names it", code === 1 && out.includes("INVALID") && out.includes("broken.changelog-feed.json"), out);
  fs.rmSync(path.join(feedDir, "broken.changelog-feed.json"));
  const ok = execFileSync(process.execPath, [path.join(pluginDir, "changelog.mts"), "check", feedDir], { encoding: "utf8" });
  check("2q CLI check passes on valid feeds", ok.startsWith("ok "), ok);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed${failed === 0 ? " — ALL PASS" : ""}`);
process.exit(failed === 0 ? 0 : 1);
