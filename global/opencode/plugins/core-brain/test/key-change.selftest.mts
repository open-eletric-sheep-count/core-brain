// A new service key is announced once to every main session that was open before it changed, with the
// restart its client needs; a session opened after the change is never told.
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "key-change-"));
process.env.CORE_BRAIN_HOME = root;

const { keyChangeNotice, KEY_CHANGE_MARKER } = await import("../key-change.mts");
let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const keyFile = join(root, "service-token");
const writeKeyAt = (seconds: number) => { writeFileSync(keyFile, "key\n"); utimesSync(keyFile, seconds, seconds); };
const seenAt = (session: string, seconds: number) => utimesSync(join(root, "sessions-seen", session), seconds, seconds);
const now = Math.floor(Date.now() / 1000);

try {
  check("without a key nothing is said", keyChangeNotice({ session: "old", main: true, client: "claude" }) === "");
  seenAt("old", now - 3600);
  keyChangeNotice({ session: "codex-old", main: true, client: "codex" }); seenAt("codex-old", now - 3600);
  keyChangeNotice({ session: "oc-old", main: true, client: "opencode" }); seenAt("oc-old", now - 3600);

  writeKeyAt(now - 60);
  check("a subagent is never told", keyChangeNotice({ session: "old", main: false, client: "claude" }) === "");
  const claude = keyChangeNotice({ session: "old", main: true, client: "claude" });
  check("a Claude session open before the change is told", claude.startsWith(KEY_CHANGE_MARKER));
  check("it is told to restart the Claude Code session", claude.includes("restart this Claude Code session"));
  check("it is told only once", keyChangeNotice({ session: "old", main: true, client: "claude" }) === "");
  check("a Codex session is told to restart Codex", keyChangeNotice({ session: "codex-old", main: true, client: "codex" }).includes("restart this Codex session"));
  check("an OpenCode session is told to restart OpenCode", keyChangeNotice({ session: "oc-old", main: true, client: "opencode" }).includes("restart OpenCode"));
  check("a session first seen after the change is not told", keyChangeNotice({ session: "new", main: true, client: "claude" }) === "");

  writeKeyAt(now);
  check("a second change is told again to the session open before it", keyChangeNotice({ session: "old", main: true, client: "claude" }).startsWith(KEY_CHANGE_MARKER));
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("all key-change checks passed");
