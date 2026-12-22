// Asked by the crontab before it opens a dream session (`onlyIf`): exit code 1 when the dream would be
// refused, because dreams are off or today's are done. In doubt it lets the dream go: `core_memory` decides.
//
// Usage: node dream-ready.mts <AGENT>

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = process.env.CORE_BRAIN_HOME ?? join(homedir(), ".config", "core-brain");

function refusal(agent: string): string {
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  if (config.dreams !== true) return "dreams are off";
  const file = join(root, "memory.db");
  if (!existsSync(file)) return "";
  const perDay = typeof config.dreamPerDay === "number" && config.dreamPerDay >= 0 ? Math.floor(config.dreamPerDay) : 1;
  const database = new DatabaseSync(file, { readOnly: true });
  // The day is UTC, as in the engine's own limit.
  const row = database.prepare("SELECT count(*) AS n FROM dreams WHERE namespace = ? AND substr(started_at, 1, 10) = ?")
    .get(`agent:${agent}`, new Date().toISOString().slice(0, 10)) as { n: number };
  database.close();
  return row.n >= perDay ? `already dreamed today (${row.n}/${perDay})` : "";
}

try {
  const reason = refusal(process.argv[2] ?? "ORACLE");
  if (reason) {
    console.log(reason);
    process.exitCode = 1;
  }
} catch (error) {
  console.log(`unknown: ${(error as Error).message}`);
}
