// In OpenCode the notice of a newer Core Brain reaches a main session through this plugin's prompt and
// context hooks, once; a subagent never gets it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "update-notice-"));
process.env.HOME = join(root, "home");
process.env.CORE_BRAIN_HOME = join(root, "hub");
mkdirSync(process.env.CORE_BRAIN_HOME, { recursive: true });
writeFileSync(join(process.env.CORE_BRAIN_HOME, "skills-index.json"), JSON.stringify({ skills: [] }));
writeFileSync(join(process.env.CORE_BRAIN_HOME, "update-check.json"),
  JSON.stringify({ installed: "1.0.0", latest: "99.0.0", checkedAt: new Date().toISOString() }));

type Handler = (event: Record<string, unknown>) => Promise<void>;
const handlers = new Map<string, Handler>();
const ctx = {
  session: {
    hook: async (name: string, handler: Handler) => (handlers.set(name, handler), { dispose() {} }),
    get: async ({ sessionID }: { sessionID: string }) => (sessionID === "child" ? { parentID: "main" } : {}),
  },
};

let failures = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) failures += 1; };
const turn = async (session: string) => {
  const system: Array<{ type: string; text: string }> = [];
  await handlers.get("prompt")?.({ sessionID: session, prompt: { text: "hi" } });
  await handlers.get("context")?.({ sessionID: session, system });
  return system.map((part) => part.text).join("\n");
};

try {
  const { default: plugin } = await import("../index.ts");
  const dispose = await plugin.setup(ctx as never);
  check("a main session hears that a newer version is out", (await turn("main")).includes("[core-brain:update] Core Brain 99.0.0 is out"));
  check("and hears it only once", !(await turn("main")).includes("[core-brain:update]"));
  check("a subagent never hears it", !(await turn("child")).includes("[core-brain:update]"));
  dispose();
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures === 0 ? "update notice selftest: all passed" : `update notice selftest: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
