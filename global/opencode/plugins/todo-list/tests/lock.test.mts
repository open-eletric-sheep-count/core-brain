// lock.test.mts — one op at a time per list (store.ts `withListLock`), USER 2026-12-16: an OpenCode
// session and a Claude Code session (through the Jarvis and `todo.mts`) may share one list, so a
// concurrent write must never erase another. Drives the REAL command line in separate processes.
//
// Run: node --test tests/lock.test.mts

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFile, execFileSync } from "node:child_process";

const CLI = path.join(import.meta.dirname, "..", "todo.mts");
const ID = "ses_locktest";

function freshHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "todo-lock-"));
}

function run(home: string, input: unknown): string {
  return execFileSync(process.execPath, [CLI, ID, JSON.stringify(input)], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
}

function runAsync(home: string, input: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ID, JSON.stringify(input)], { env: { ...process.env, HOME: home } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

function listFile(home: string): string {
  return path.join(home, ".local", "share", "opencode-todo", `${ID}.json`);
}

const OPS = path.join(import.meta.dirname, "..", "ops.ts");
const CLIENTS = 4;
const STEPS = 40;

/** One client: STEPS updates of its own item, back to back, in its own process. */
function client(home: string, index: number): Promise<void> {
  const code =
    `const { runTodo } = await import(${JSON.stringify(OPS)});\n` +
    `for (let step = 1; step <= ${STEPS}; step++) {\n` +
    `  const answer = runTodo(${JSON.stringify(ID)}, { op: "update", items: [{ id: ${index}, content: "client ${index} step " + step }] });\n` +
    `  if (!answer.startsWith("TODO updated")) { console.error(answer); process.exit(1); }\n` +
    `}\n`;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, HOME: home } },
      (error, _stdout, stderr) => (error ? reject(new Error(stderr || String(error))) : resolve()));
  });
}

test("several clients changing the same list at once: no change is lost", async () => {
  const home = freshHome();
  const items = Array.from({ length: CLIENTS }, (_, i) => ({ content: `item ${i + 1}` }));
  run(home, { op: "write", items });
  // Each client rewrites its own item many times: without the lock, read-modify-write races make a
  // client's write land on a list read before another client's write, erasing it.
  await Promise.all(items.map((_, i) => client(home, i + 1)));
  const stored = JSON.parse(fs.readFileSync(listFile(home), "utf8"));
  assert.deepEqual(
    stored.items.map((item: { content: string }) => item.content),
    items.map((_, i) => `client ${i + 1} step ${STEPS}`),
  );
  assert.equal(fs.existsSync(`${listFile(home)}.lock`), false, "the lock is released");
});

test("a lock left by a dead process is taken over", () => {
  const home = freshHome();
  run(home, { op: "write", items: [{ content: "a" }] });
  const lock = `${listFile(home)}.lock`;
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.match(run(home, { op: "update", items: [{ id: 1, content: "b" }] }), /^TODO updated/);
  assert.equal(fs.existsSync(lock), false);
});

test("a list held by another client refuses after the wait, and nothing is changed", () => {
  const home = freshHome();
  run(home, { op: "write", items: [{ content: "a" }] });
  const before = fs.readFileSync(listFile(home), "utf8");
  const lock = `${listFile(home)}.lock`;
  fs.mkdirSync(lock); // fresh: well under the 10 s after which a lock counts as abandoned
  try {
    const started = Date.now();
    const answer = run(home, { op: "update", items: [{ id: 1, content: "b" }] });
    assert.match(answer, /^ERROR: todo update failed: the list is busy .*Nothing was changed/s);
    assert.ok(Date.now() - started >= 4_500, "it waited before giving up");
  } finally {
    fs.rmdirSync(lock);
  }
  assert.equal(fs.readFileSync(listFile(home), "utf8"), before);
});
