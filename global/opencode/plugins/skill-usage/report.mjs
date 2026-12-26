#!/usr/bin/env node
// skill-usage report — what the USER actually uses, read from the hub's load log (skill-load.jsonl).
//
// Usage:  node report.mjs [--json] [--skills <dir>]
//
// It answers three questions and nothing else: which skills were used, how many times, and when —
// plus the ones never used, which is the list the USER wants to delete from. No network, no
// dependency, and it never writes anything.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SKILLS_DIR, LOAD_LOG } from "../skill-gateway/skill-gateway.mts";
import { knownSkills } from "./rules.mts";

const STATE_DIR = join(homedir(), ".local", "state", "opencode");
const FIRST_SEEN_FILE = join(STATE_DIR, "skill-first-seen.json");

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

const SKILLS_DIR = argument("--skills", DEFAULT_SKILLS_DIR);
function installed() {
  return knownSkills(SKILLS_DIR);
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
  if (!existsSync(LOAD_LOG)) return { counts, last };
  for (const line of readFileSync(LOAD_LOG, "utf8").split("\n")) {
    if (line.trim().length === 0) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const skill = row.skill ?? "";
    if (skill.length === 0 || row.found === false) continue;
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
