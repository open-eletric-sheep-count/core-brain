// Labs: features still on trial, behind one global switch, `"labs"` in the core-brain config
// (`<memory home>/config.json`). Off unless it is literally `true` (USER, 2026-12-24): a trial must
// not start by itself, or the week measured «before» it is lost. Read on every call, so flipping the
// switch needs no restart. A feature that passes its trial leaves Labs and stops asking.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function labsConfigFile(): string {
  return join(process.env.CORE_BRAIN_HOME || join(homedir(), ".config", "core-brain"), "config.json");
}

/** The core-brain config as an object; `{}` when it is missing or broken. */
export function coreBrainConfig(file: string = labsConfigFile()): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function labsEnabled(file: string = labsConfigFile()): boolean {
  return coreBrainConfig(file).labs === true;
}
