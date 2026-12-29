// The OpenCode password goes only to a listener of this same user.
//   node --test test/listener.test.mts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "crontab-listener-test."));
const serviceFile = join(home, "service.json");
process.env.OPENCODE_SERVICE_FILE = serviceFile;
process.env.CRONTAB_CONFIG = join(home, "none.json");

const { listenerUid, listenerIsOurs } = await import("../listener-owner.mts");
const crontab = await import("../index.ts");
test.after(() => rmSync(home, { recursive: true, force: true }));

const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const row = (local: string, state: string, uid: number) =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 1 1 0000000000000000 100 0 0 10 0`;

test("the listener's uid is read from the kernel table, listening rows only", () => {
  const tcp = [HEADER, row("0100007F:BB57", "01", 1000), row("0100007F:BB57", "0A", 1001)].join("\n");
  assert.equal(listenerUid([tcp], 47959), 1001);
  assert.equal(listenerUid([tcp], 47960), null);
  const tcp6 = [HEADER, row("00000000000000000000000001000000:BB57", "0A", 1000)].join("\n");
  assert.equal(listenerUid([HEADER, tcp6], 47959), 1000);
});

test("a server of this user is ours; a port nobody listens on is not", async () => {
  const server = http.createServer((_, res) => res.end("[]"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  assert.equal(listenerIsOurs(`http://127.0.0.1:${port}`), true);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(listenerIsOurs(`http://127.0.0.1:${port}`), false);
});

test("with nobody of this user on the port, the crontab sends no password", async () => {
  const server = http.createServer((_, res) => res.end("[]"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  writeFileSync(serviceFile, JSON.stringify({ url: `http://127.0.0.1:${port}`, password: "fake-secret" }));
  assert.equal(await crontab.reapFinished({ schedules: [] } as never, Date.now()), 0);
});
