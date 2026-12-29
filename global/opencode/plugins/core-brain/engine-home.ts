// Where the running engine lives, written to `<memory-home>/engine.json` each time it starts.
//
// Scripts outside the plugin tree (the dream skill) need the engine, and the skill folder and the
// plugin folder move independently: on 2026-12-26 the skills moved and a path guessed from the
// script's own folder stopped resolving. The engine records its folder instead, so nobody guesses.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ENGINE_FILE_NAME = "engine.json";

const ENGINE_DIR = dirname(fileURLToPath(import.meta.url));

export function memoryHome(): string {
  return process.env.CORE_BRAIN_HOME || join(homedir(), ".config", "core-brain");
}

/** Writes `{ dir }` atomically; a failure is reported, never thrown: the engine runs without it. */
export function recordEngineHome(home: string = memoryHome(), dir: string = ENGINE_DIR): void {
  const file = join(home, ENGINE_FILE_NAME);
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, `${JSON.stringify({ dir }, null, 1)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    console.warn(`[core-brain] ${file} could not be written: ${String(error)}`);
  }
}
