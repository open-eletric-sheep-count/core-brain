#!/usr/bin/env node
// skill-usage report — what the USER actually uses, read from the diary the plugin writes.
//
// Usage:  node report.mjs [--json] [--skills <dir>]
//
// It answers three questions and nothing else: which skills were used, how many times, and when —
// plus the ones never used, which is the list the USER wants to delete from. No network, no
// dependency, and it never writes anything.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const STATE_DIR = join(homedir(), ".local", "state", "opencode");
const USAGE_FILE = join(STATE_DIR, "skill-usage.jsonl");
const FIRST_SEEN_FILE = join(STATE_DIR, "skill-first-seen.json");

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

const SKILLS_DIR = argument("--skills", join(homedir(), ".config", "opencode", "skills"));
/** The gateway's index: the skills that exist now that they no longer live in the home. */
const GATEWAY_INDEX = join(STATE_DIR, "skills-index.json");

/**
 * The skills that exist, in the order of trust: the gateway's index first, the folder second.
 *
 * Since 2026-12-12 the skills live in the repositories and the home no longer holds them (the skill
 * tool reads the repo paths directly). The report has to follow the same list as the gateway, or
 * «never used» would be answered against an empty folder — the report would lose half its meaning
 * exactly when the skills moved (USER, 2026-12-12).
 */
function installed() {
  try {
    if (existsSync(GATEWAY_INDEX)) {
      const index = JSON.parse(readFileSync(GATEWAY_INDEX, "utf8"));
      const ids = (index.skills ?? []).map((skill) => skill.id).filter(Boolean);
      if (ids.length > 0) return ids;
    }
  } catch {
    // fall through to the folder
  }
  if (!existsSync(SKILLS_DIR)) return [];
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function firstSeen() {
  try {
    return JSON.parse(readFileSync(FIRST_SEEN_FILE, "utf8"));
  } catch {
    return {};
  }
}

function usage() {
  const counts = new Map();
  const last = new Map();
  if (!existsSync(USAGE_FILE)) return { counts, last };
  for (const line of readFileSync(USAGE_FILE, "utf8").split("\n")) {
    if (line.trim().length === 0) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const skill = row.skill ?? "";
    if (skill.length === 0) continue;
    counts.set(skill, (counts.get(skill) ?? 0) + 1);
    const at = row.at ?? "";
    if (at > (last.get(skill) ?? "")) last.set(skill, at);
  }
  return { counts, last };
}

const names = new Set([...installed(), ...usage().counts.keys()]);
const seen = firstSeen();
const { counts, last } = usage();

const rows = [...names].map((skill) => ({
  skill,
  firstSeen: seen[skill] ?? "—",
  uses: counts.get(skill) ?? 0,
  lastUsed: last.get(skill) ? last.get(skill).replace("T", " ").slice(0, 16) : "—",
}));

rows.sort((a, b) => b.uses - a.uses || a.skill.localeCompare(b.skill));

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(rows, null, 1));
} else {
  const width = Math.max(5, ...rows.map((row) => row.skill.length));
  console.log(`${"skill".padEnd(width)}  first seen  uses  last used`);
  console.log("-".repeat(width + 36));
  for (const row of rows) {
    console.log(
      `${row.skill.padEnd(width)}  ${row.firstSeen.padEnd(10)}  ${String(row.uses).padStart(4)}  ${row.lastUsed}`,
    );
  }
  const never = rows.filter((row) => row.uses === 0).map((row) => row.skill);
  console.log(
    `\n${rows.length} skills · ${rows.reduce((sum, row) => sum + row.uses, 0)} uses · ` +
      `${never.length} never used${never.length ? ": " + never.join(", ") : ""}`,
  );
}
