#!/usr/bin/env node
// migrate-episodes-dreams.mjs — one-shot import of the JSON store files into memory.db.
//
// WHY: only `memories` were migrated to SQLite. The episodic diary (`episodes.json`) and the dream
// records (`dreams.json`) stayed as files, so the store today is half in one place and half in the
// other (USER, 2026-12-01). This script copies them across, idempotently, and proves the counts.
//
//   node scripts/migrate-episodes-dreams.mjs --dry-run   # report only
//   node scripts/migrate-episodes-dreams.mjs             # import
//
// It NEVER deletes or rewrites a JSON file: the files stay exactly as they are, for rollback.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

const HOME = process.env.CORE_BRAIN_HOME ?? path.join(os.homedir(), ".config", "core-brain");
const DB = path.join(HOME, "memory.db");
const DRY = process.argv.includes("--dry-run");

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Every namespace that has data on disk: `global` plus one per agent directory. */
function namespaces() {
  const out = [];
  const global = path.join(HOME, "global");
  if (fs.existsSync(global)) out.push({ ns: "global", dir: global });
  const agents = path.join(HOME, "agents");
  if (fs.existsSync(agents)) {
    for (const name of fs.readdirSync(agents)) {
      const dir = path.join(agents, name);
      if (fs.statSync(dir).isDirectory()) out.push({ ns: `agent:${name}`, dir });
    }
  }
  return out;
}

if (!fs.existsSync(DB)) {
  console.error(`[migrate] no database at ${DB}`);
  process.exit(1);
}

const db = new DatabaseSync(DB);
db.exec(`
  CREATE TABLE IF NOT EXISTS episodes (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    agent TEXT,
    at TEXT NOT NULL,
    summary TEXT NOT NULL,
    session_id TEXT,
    channel TEXT,
    tags TEXT,
    engram_ids TEXT,
    dreamed_at TEXT,
    created_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_episodes_ns_at ON episodes(namespace, at);

  CREATE TABLE IF NOT EXISTS dream_links (
    dream_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    PRIMARY KEY (dream_id, kind, ref)
  );
`);

const insertEpisode = db.prepare(
  `INSERT OR IGNORE INTO episodes
   (id, namespace, agent, at, summary, session_id, channel, tags, engram_ids, dreamed_at, created_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
);
const insertDream = db.prepare(
  `INSERT OR IGNORE INTO dreams
   (id, namespace, started_at, finished_at, status, episodes, created, reinforced, merged, pending, similar)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
);
const insertLink = db.prepare(
  `INSERT OR IGNORE INTO dream_links (dream_id, namespace, kind, ref) VALUES (?,?,?,?)`,
);

let expectedEpisodes = 0;
let importedEpisodes = 0;
let expectedDreams = 0;
let importedDreams = 0;

for (const { ns, dir } of namespaces()) {
  const episodes = readJson(path.join(dir, "episodes.json"));
  const dreams = readJson(path.join(dir, "dreams.json"));

  expectedEpisodes += episodes.length;
  expectedDreams += dreams.length;

  for (const episode of episodes) {
    if (typeof episode?.id !== "string" || typeof episode?.at !== "string") continue;
    if (!DRY) {
      insertEpisode.run(
        episode.id,
        ns,
        typeof episode.agent === "string" ? episode.agent : null,
        episode.at,
        typeof episode.summary === "string" ? episode.summary : "",
        typeof episode.sessionId === "string" ? episode.sessionId : null,
        typeof episode.channel === "string" ? episode.channel : null,
        Array.isArray(episode.tags) ? JSON.stringify(episode.tags) : null,
        Array.isArray(episode.engramIds) ? JSON.stringify(episode.engramIds) : null,
        typeof episode.dreamedAt === "string" ? episode.dreamedAt : null,
        new Date().toISOString(),
      );
    }
    importedEpisodes += 1;
  }

  for (const dream of dreams) {
    if (typeof dream?.id !== "string" || typeof dream?.at !== "string") continue;
    if (!DRY) {
      insertDream.run(
        dream.id,
        ns,
        dream.at,
        null,
        "done",
        Array.isArray(dream.episodes) ? dream.episodes.length : 0,
        Array.isArray(dream.memories) ? dream.memories.length : 0,
        Array.isArray(dream.reinforced) ? dream.reinforced.length : 0,
        0,
        0,
        null,
      );
      for (const ref of dream.episodes ?? []) insertLink.run(dream.id, ns, "episode", String(ref));
      for (const ref of dream.memories ?? []) insertLink.run(dream.id, ns, "memory", String(ref));
      for (const ref of dream.reinforced ?? []) insertLink.run(dream.id, ns, "reinforced", String(ref));
    }
    importedDreams += 1;
  }
}

const counted = db.prepare("SELECT COUNT(*) AS n FROM episodes").get()?.n ?? 0;
const countedDreams = db.prepare("SELECT COUNT(*) AS n FROM dreams").get()?.n ?? 0;
const links = db.prepare("SELECT COUNT(*) AS n FROM dream_links").get()?.n ?? 0;

console.log(
  [
    `[migrate] ${DRY ? "DRY RUN — nothing written" : "import done"} · db=${DB}`,
    `  episodes: ${expectedEpisodes} in the files, ${importedEpisodes} processed, ${counted} in the table`,
    `  dreams:   ${expectedDreams} in the files, ${importedDreams} processed, ${countedDreams} in the table`,
    `  dream links: ${links}`,
  ].join("\n"),
);

db.close();
