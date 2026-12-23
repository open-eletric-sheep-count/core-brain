// The memory engine over HTTP, end to end: a server with the /memory/* routes on a disposable store, and the
// plugin's remote engine talking to it. Offline (fixture embedder), no clock, no real store touched.
//   node mcp/test/memory-routes.selftest.mts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "core-brain-memory-routes-"));
process.env.CORE_BRAIN_HOME = home;
process.env.CORE_BRAIN_STORE = "json";
process.env.CORE_BRAIN_EMBEDDER = "fixture";
writeFileSync(join(home, "config.json"), JSON.stringify({
  agents: [{ name: "ORACLE", hasGlobalAccess: true, private: false, inject: true }],
  memoriesPerContext: 3,
}));

const { memoryRoute } = await import("../memory-routes.mts");
const { createRemoteEngine } = await import("../../remote-engine.ts");
const server = createServer((request, response) => void memoryRoute(request, response));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });

test("the settings come from the service's config", async () => {
  const engine = await createRemoteEngine(base);
  assert.equal(engine.resolvePolicy("ORACLE").inject, true);
  assert.deepEqual(engine.resolvePolicy("NOBODY"), { ...engine.resolvePolicy("NOBODY"), name: "NOBODY", inject: false });
  assert.equal(engine.memoriesPerContext(), 3);
  assert.equal(engine.injectionLog(), false);
});

test("what one client stores, another recalls, through the service", async () => {
  const writer = await createRemoteEngine(base);
  const stored: any = await writer.invoke("ORACLE", { op: "store", text: "Gand prefers short answers by voice" } as any);
  assert.ok(stored.id, JSON.stringify(stored));
  const reader = await createRemoteEngine(base);
  const recalled: any = await reader.invoke("ORACLE", { op: "recall", query: "short answers voice" } as any);
  assert.ok(JSON.stringify(recalled).includes("Gand prefers short answers by voice"), JSON.stringify(recalled));
});

test("an engine error reaches the caller as an error", async () => {
  const engine = await createRemoteEngine(base);
  await assert.rejects(engine.invoke("ORACLE", { op: "no-such-op" } as any));
});

test("no service: memory is off (nobody opted in, invoke fails with the reason), logged once", async () => {
  const lines: string[] = [];
  const engine = await createRemoteEngine("http://127.0.0.1:1", (line) => lines.push(line));
  assert.equal(engine.resolvePolicy("ORACLE").inject, false);
  assert.equal(engine.memoriesPerContext(), 0);
  await assert.rejects(engine.invoke("ORACLE", { op: "who" } as any), /TEMPORARILY UNAVAILABLE.*attempt 1 of 5.*Do not tell the USER yet/);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /unavailable/);
});

test("five failed calls in a row: now the USER must be told", async () => {
  const engine = await createRemoteEngine("http://127.0.0.1:1", () => {});
  for (let attempt = 1; attempt <= 4; attempt++) {
    await assert.rejects(engine.invoke("ORACLE", { op: "who" } as any), new RegExp(`attempt ${attempt} of 5`));
  }
  await assert.rejects(engine.invoke("ORACLE", { op: "who" } as any), /PERMANENTLY UNAVAILABLE \(5 failed calls in a row.*Tell the USER now/);
  process.env.CORE_BRAIN_SERVICE_ATTEMPTS = "2";
  try {
    const short = await createRemoteEngine("http://127.0.0.1:1", () => {});
    await assert.rejects(short.invoke("ORACLE", { op: "who" } as any), /attempt 1 of 2/);
    await assert.rejects(short.invoke("ORACLE", { op: "who" } as any), /PERMANENTLY/);
  } finally {
    delete process.env.CORE_BRAIN_SERVICE_ATTEMPTS;
  }
});

test("a service that comes up later is used without a restart", async () => {
  const late = createServer((request, response) => void memoryRoute(request, response));
  const engine = await createRemoteEngine("http://127.0.0.1:47391", () => {});
  assert.equal(engine.resolvePolicy("ORACLE").inject, false);
  await new Promise<void>((done) => late.listen(47391, "127.0.0.1", done));
  try {
    assert.match(JSON.stringify(await engine.invoke("ORACLE", { op: "who" } as any)), /ORACLE/);
    assert.equal(engine.resolvePolicy("ORACLE").inject, true);
  } finally {
    late.close();
  }
});
