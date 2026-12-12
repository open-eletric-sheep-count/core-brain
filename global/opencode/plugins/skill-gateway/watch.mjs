#!/usr/bin/env node
// skill-gateway watch — keeps the skills index current while the machine is on.
//
// Started ONCE (by the plugin, which holds a lock so a second OpenCode session never starts a second
// copy). Every `intervalSeconds` it rescans the configured sources and rewrites the index only when
// something changed: skills added appear, skills deleted disappear, and nothing is left pointing at a
// folder that no longer exists.
//
// It is deliberately dumb: no file-system events, no dependency, no partial state. A scan every thirty
// seconds costs a few milliseconds and cannot get out of step with the disk.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = join(HERE, "config.json");
const STATE_DIR = join(homedir(), ".local", "state", "opencode");
const INDEX_FILE = join(STATE_DIR, "skills-index.json");
const LOCK_FILE = join(STATE_DIR, "skill-gateway.lock");

function expand(path) {
  return path.replace(/^~(?=$|\/)/, homedir()).replace(/^\$HOME/, homedir());
}

function config() {
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    return {
      sources: (Array.isArray(parsed.sources) ? parsed.sources : []).map(expand),
      intervalSeconds: Number(parsed.intervalSeconds) > 0 ? Number(parsed.intervalSeconds) : 30,
    };
  } catch {
    return { sources: [join(homedir(), ".config", "opencode", "skills")], intervalSeconds: 30 };
  }
}

function describe(folder, id) {
  const manifest = join(folder, "SKILL.md");
  if (!existsSync(manifest)) return null;
  const text = readFileSync(manifest, "utf8");
  let name = id;
  let description = "";
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (front) {
    const block = front[1];
    const nameLine = block.match(/^name:\s*(.+)$/m);
    const descriptionBlock = block.match(/^description:\s*([\s\S]*?)(?=\r?\n[a-zA-Z-]+:\s|\s*$)/m);
    if (nameLine) name = nameLine[1].trim().replace(/^["']|["']$/g, "");
    if (descriptionBlock) description = descriptionBlock[1].trim().replace(/\s+/g, " ");
    if (/^[>|]-?$/.test(description)) {
      const lines = block.split(/\r?\n/);
      const start = lines.findIndex((line) => /^description:\s*[>|]-?\s*$/.test(line));
      const parts = [];
      for (let index = start + 1; index < lines.length && /^\s+\S/.test(lines[index]); index += 1) {
        parts.push(lines[index].trim());
      }
      description = parts.join(" ");
    }
  }
  if (!description) {
    const prose = text
      .replace(/^---\r?\n[\s\S]*?\r?\n---/, "")
      .split("\n")
      .find((line) => line.trim().length > 40);
    description = prose ? prose.trim() : "";
  }
  return { id, name, description, path: manifest };
}

/** Every skill now on disk, first source winning — the same rule the build command uses. */
function scan(sources) {
  const skills = new Map();
  for (const source of sources) {
    if (!existsSync(source)) continue;
    for (const entry of readdirSync(source)) {
      const folder = join(source, entry);
      try {
        if (!statSync(folder).isDirectory()) continue;
      } catch {
        continue;
      }
      if (skills.has(entry)) continue;
      const skill = describe(folder, entry);
      if (skill) skills.set(entry, skill);
    }
  }
  return [...skills.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function current() {
  try {
    return JSON.parse(readFileSync(INDEX_FILE, "utf8")).skills ?? [];
  } catch {
    return null;
  }
}

const { sources, intervalSeconds } = config();
let running = true;
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    running = false;
    try {
      if (existsSync(LOCK_FILE)) unlinkSync(LOCK_FILE);
    } catch {
      // a lock that cannot be removed is a lock the next start will confirm is stale
    }
    process.exit(0);
  });
}

// The PID is written once, at start: whoever wants to know if a watcher is alive reads this file.
try {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
} catch {
  // Without a lock it still watches; the plugin's own check is the fallback.
}

let previous = current();

function tick() {
  const skills = scan(sources);
  const before = new Map((previous ?? []).map((skill) => [skill.id, skill.path]));
  const after = new Map(skills.map((skill) => [skill.id, skill.path]));
  const added = [...after.keys()].filter((id) => !before.has(id));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const changed =
    previous === null ||
    added.length > 0 ||
    removed.length > 0 ||
    [...after.entries()].some(([id, path]) => before.get(id) !== path);

  if (!changed) return;
  try {
    writeFileSync(
      INDEX_FILE,
      JSON.stringify({ builtAt: new Date().toISOString(), sources, skills }, null, 1),
    );
  } catch {
    return;
  }
  previous = skills;
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  for (const id of added) console.log(`${stamp} + ${id}`);
  for (const id of removed) console.log(`${stamp} - ${id}`);
  if (added.length === 0 && removed.length === 0) {
    console.log(`${stamp} · ${skills.length} skills · index rebuilt`);
  }
}

tick();
setInterval(() => {
  if (running) tick();
}, intervalSeconds * 1000);
