// help.test.mts — the short `todo` description and `todo_help` (house rule, USER 2026-12-13).
//
// Dev-only, zero dependencies. Drives the REAL plugin through setup(ctx) with HOME redirected to a
// fresh mkdtemp per test (store.ts resolves the data dir from os.homedir() at call time).
// Pins: the description is short, keeps the destructive rule (no `add`; `write` replaces the WHOLE
// list; read first) and points at todo_help; help with no topic / per topic / unknown topic; help
// touches no store; no rule of the old long description was lost; every refusal ends with
// "— todo_help <topic>".

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const PLUGIN = new URL("../", import.meta.url);
const { default: plugin } = await import(new URL("index.ts", PLUGIN).href);
const { filePathFor } = await import(new URL("store.ts", PLUGIN).href);

const tools = new Map();
await plugin.setup({
  tool: {
    transform: async (cb) => {
      cb({ add: (t) => tools.set(t.name, t) });
      return { dispose() {} };
    },
  },
  session: { hook: async () => ({ dispose() {} }) },
});
const todo = tools.get("todo");
const help = tools.get("todo_help");

const ORIGINAL_HOME = process.env.HOME;
let home = null;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "todo-help-"));
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = ORIGINAL_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

const run = async (input, sessionID = "help-session") => (await todo.execute(input, { sessionID })).content;
const ask = async (topic) => (await help.execute(topic === undefined ? {} : { topic })).content;
const flat = (text) => String(text).replace(/\s+/g, " ").toLowerCase();
const TOPICS = ["read", "write", "update", "remove", "clear", "ordering", "structure", "statuses"];

test("both tools are registered in the same transform", () => {
  assert.ok(todo, "todo is registered");
  assert.ok(help, "todo_help is registered");
  assert.deepEqual(Object.keys(help.input.properties), ["topic"]);
});

test("the todo description is short, keeps the destructive rule and points at todo_help", () => {
  const d = todo.description;
  assert.ok(d.length < 200, `${d.length} chars`);
  assert.ok(d.endsWith("Run todo_help for details."), d);
  assert.match(d, /no `add` op/);
  assert.match(d, /`write` REPLACES the WHOLE list/);
  assert.match(d, /`read` first/);
  assert.ok(help.description.length < 200);
  for (const [name, spec] of Object.entries(todo.input.properties.items.items.properties)) {
    assert.ok(String(spec.description ?? "").length <= 60, `items.${name} description is short`);
  }
});

test("todo_help with no topic: every op on one line and the topics, under 25 lines", async () => {
  const usage = await ask();
  assert.ok(usage.split("\n").length < 25, `${usage.split("\n").length} lines`);
  for (const op of ["read", "write", "update", "remove", "clear"]) {
    assert.match(usage, new RegExp(`^  ${op} `, "m"), op);
  }
  assert.match(usage, /^Topics: read · write · update · remove · clear · ordering · structure · statuses$/m);
  assert.match(usage, /THERE IS NO `add` OP/);
  assert.equal(await ask(""), usage);
});

test("todo_help answers every topic with its own detail, and an unknown topic with the usage", async () => {
  const usage = await ask();
  for (const topic of TOPICS) {
    const body = await ask(topic);
    assert.notEqual(body, usage, topic);
    assert.ok(body.length > 100, topic);
  }
  assert.equal(await ask("nope"), `${usage}\n\n(no topic called "nope")`);
});

test("todo_help never touches the store", async () => {
  for (const topic of [undefined, ...TOPICS, "nope"]) await ask(topic);
  assert.equal(fs.existsSync(filePathFor("help-session")), false);
  assert.deepEqual(fs.readdirSync(home), []);
});

// No rule lost: each sentence of the OLD long description now lives in the topic that owns it.
const KEPT = {
  write: [
    "replace the whole list with `items` (an empty array clears it)",
    "THERE IS NO `add` OP — and no way to add an item except `write`: call `read`, insert the new item where it belongs in the list you got back, and send the WHOLE list in `items`.",
    "A partial list deletes whatever you leave out, so never send only the new item.",
    "`write` assigns fresh ids to every item (an id already in the store is never reused): call `read` afterwards to see the ids you now have, and use those for `update`/`remove`.",
    "Write item texts in plain, user-friendly language — the user reads the panel (no internal jargon).",
  ],
  read: ["return the current list"],
  update: [
    "change content/status/priority/depth of items addressed by `id`",
    "Ids are stable integers, never reused — always reuse the ids reported by previous calls",
  ],
  remove: ["delete items by `id`"],
  clear: ["delete the whole list"],
  structure: [
    "Sub-steps are nested under their parent, never new roots — set `depth` (0 = top level, 1 = child, …) and write the child right after its parent.",
    "Do NOT write numbers like `1)` in content — the hierarchical numbering (1, 1.1, 1.1.1…) is generated automatically and renumbers itself on insert/remove",
    "a level jump is clamped and reported",
  ],
  statuses: ["pending | in_progress | completed | cancelled", "high | medium | low"],
  ordering: [
    "To START, CLOSE or CANCEL an item, every item before it must already be closed (completed/cancelled) or be one of its own ancestors in progress: `3`, `3.1`, `3.1.2` together are fine; `4.3` while `3.1` is in progress, `1.1` while `1` has not started, closing `1.4` while `1.3` is pending, or closing `2` while `1` still runs are all refused.",
    "A closed item may not have an open descendant: finish or cancel `1.1` before closing or cancelling `1`.",
    "A pending item may not have a completed or cancelled descendant: start `1` (or close it) before finishing `1.1`, and an item with a closed descendant cannot be set back to pending.",
    "A removal or insertion that would leave any of these states behind is refused too. Rejections change nothing",
  ],
};
for (const [topic, phrases] of Object.entries(KEPT)) {
  test(`todo_help ${topic} keeps every rule of the old description`, async () => {
    const body = flat(await ask(topic));
    for (const phrase of phrases) assert.ok(body.includes(flat(phrase)), `${topic} lost: ${phrase}`);
  });
}

// Every refusal explains itself and ends by naming the help topic.
const item = (content, status = "pending", depth = 0) => ({ content, status, depth });

test("the add refusal explains the way out and ends with — todo_help write", async () => {
  const out = await run({ op: "add", items: [item("x")] });
  assert.match(out, /send the WHOLE list with `write`/);
  assert.ok(out.endsWith("— todo_help write"), out);
});

test("an unknown op names the vocabulary, says there is no add, and ends with — todo_help", async () => {
  const out = await run({ op: "insert" });
  assert.match(out, /expected one of: read, write, update, remove, clear/);
  assert.match(out, /there is no `add`/);
  assert.ok(out.endsWith("— todo_help"), out);
});

test("ordering refusals (write, update, remove) end with — todo_help ordering", async () => {
  const w = await run({ op: "write", items: [item("a"), item("b", "in_progress")] });
  assert.match(w, /^ERROR: cannot start 2 \(id 2\): 1 \(id 1\) is not in progress\./);
  assert.ok(w.endsWith("Nothing was changed. — todo_help ordering"), w);

  await run({ op: "write", items: [item("a"), item("b")] });
  const u = await run({ op: "update", items: [{ id: 2, status: "completed" }] });
  assert.match(u, /^ERROR: cannot close 2/);
  assert.ok(u.endsWith("Nothing was changed. — todo_help ordering"), u);

  await run({ op: "write", items: [item("p", "in_progress"), item("c", "completed", 1), item("o", "in_progress", 1)] });
  const r = await run({ op: "remove", items: [{ id: 3 }] });
  assert.match(r, /^ERROR: /);
  assert.ok(r.endsWith("— todo_help ordering"), r);
});

test("a write whose every item was rejected ends with — todo_help write", async () => {
  const out = await run({ op: "write", items: [{ content: " " }] });
  assert.ok(out.endsWith("Nothing was changed. — todo_help write"), out);
});

test("a corrupt store refusal ends with — todo_help clear", async () => {
  const file = filePathFor("help-session");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{oops");
  const out = await run({ op: "read" });
  assert.match(out, /Run op "clear" to discard it/);
  assert.ok(out.endsWith("— todo_help clear"), out);
});
