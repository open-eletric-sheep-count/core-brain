// The key every client shows the core-brain service (global/opencode/plugins/core-brain/service-token.mts
// reads it there; this side runs from npm's node_modules, where Node does not strip types).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWrite } from "./files.mjs";

export function tokenFile(memoryHome) {
  return path.join(memoryHome, "service-token");
}

function current(file) {
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

export function ensureToken(file, { renew, dryRun }) {
  const existing = current(file);
  if (existing && !renew) return { token: existing, status: "kept" };
  const token = randomBytes(32).toString("hex");
  if (!dryRun) atomicWrite(file, `${token}\n`, 0o600);
  return { token, status: existing ? "renewed" : "created" };
}
