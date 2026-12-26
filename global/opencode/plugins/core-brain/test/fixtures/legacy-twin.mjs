// test/fixtures/legacy-twin.mjs — a duplicate as old bases hold it.
//
// `store` refuses an active twin since 2026-12-25, so the maintenance suites that collapse
// duplicates build them the way they reached disk before: a stored memory whose text is then
// rewritten in place.

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

/** Stores a placeholder for `agent`, then gives it `text` in the JSON records `file`. */
export async function storeLegacyTwin(engine, agent, file, text) {
  const stored = await engine.invoke(agent, { op: "store", text: `legacy twin ${randomUUID()}` });
  const records = JSON.parse(readFileSync(file, "utf8"));
  records.find((record) => record.id === stored.id).text = text;
  writeFileSync(file, JSON.stringify(records, null, 2));
  return stored;
}
