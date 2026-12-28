// The key every client shows the core-brain service (global/opencode/plugins/core-brain/service-token.mts
// reads it there; this side runs from npm's node_modules, where Node does not strip types).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { atomicWrite } from "./files.mjs";

export function tokenFile(memoryHome) {
  return path.join(memoryHome, "service-token");
}

function current(file) {
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

/** Asks on a terminal only: an install without one (--yes, a script) keeps the key it has. */
export async function wantsNewToken(file, { renew, yes }) {
  if (renew || !current(file)) return Boolean(renew);
  if (yes || !process.stdin.isTTY) return false;
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await ask.question([
      "A Core Brain service key is already installed on this machine.",
      "Your agents use it to talk to the Core Brain service; you never type it, and nothing needs to be done.",
      "Make a new key only if you think this one leaked: every agent gets the new key, and open sessions must restart.",
      "Make a new key? [y/N] ",
    ].join("\n"));
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    ask.close();
  }
}

export function ensureToken(file, { renew, dryRun }) {
  const existing = current(file);
  if (existing && !renew) return { token: existing, status: "kept" };
  const token = randomBytes(32).toString("hex");
  if (!dryRun) atomicWrite(file, `${token}\n`, 0o600);
  return { token, status: existing ? "renewed" : "created" };
}
