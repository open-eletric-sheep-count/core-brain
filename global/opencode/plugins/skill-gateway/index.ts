// skill-gateway — OpenCode V2 plugin: keeps ONE indexer alive, never one per session.
//
// Why the lock matters (USER, 2026-12-12): the plugin's setup runs for every OpenCode process, and
// spawning the watcher there would leave a dozen copies scanning the same folders. So the plugin checks
// a lock holding a PID first: if that process is alive, it does nothing at all. Only the first session
// starts the watcher, and the watcher removes the lock when it stops.
//
// The watcher itself is `watch.mjs` beside this file: every `intervalSeconds` it rescans the configured
// sources, adds the new skills, drops the deleted ones, and rewrites the index only when it changed.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_DIR = join(homedir(), ".local", "state", "opencode");
const LOCK_FILE = join(STATE_DIR, "skill-gateway.lock");
const WATCHER = join(HERE, "watch.mjs");

/** The PID of the running watcher, or 0 when the lock is absent, unreadable or stale. */
function watcherPid(): number {
  try {
    if (!existsSync(LOCK_FILE)) return 0;
    const lock = JSON.parse(readFileSync(LOCK_FILE, "utf8"));
    const pid = Number(lock.pid);
    if (!Number.isInteger(pid) || pid <= 0) return 0;
    // Signal 0 asks «does this PID exist?» without touching the process.
    process.kill(pid, 0);
    return pid;
  } catch {
    return 0;
  }
}

function startOnce(): number {
  const running = watcherPid();
  if (running > 0) return running;
  try {
    if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
    if (existsSync(LOCK_FILE)) unlinkSync(LOCK_FILE);
    const child = spawn(process.execPath, [WATCHER], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return child.pid ?? 0;
  } catch {
    return 0;
  }
}

interface PluginContext {
  tool?: unknown;
}

export default {
  id: "opencode-skill-gateway",

  async setup(_ctx: PluginContext): Promise<() => void> {
    startOnce();
    // Nothing to undo per session: the watcher belongs to the machine, not to the session that
    // happened to start it, and it removes its own lock when it stops.
    return () => {};
  },
};
