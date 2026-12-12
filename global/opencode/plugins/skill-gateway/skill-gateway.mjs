#!/usr/bin/env node
// skill-gateway — the index over the USER's own skills, and the search that reads it.
//
// The problem it answers (USER, 2026-12-11): every installed skill's description is injected into every
// agent's context, whatever the task. With more than fifty skills that is a tax on all of them, and the
// alternative offered by others — hiding skills from the list — breaks the dispatches whose brief names
// a skill. So instead of hiding, this builds a small local index and lets an agent ASK for what fits.
//
//   node skill-gateway.mjs build            # index every configured source into the state dir
//   node skill-gateway.mjs search "pdf"     # the skills that answer a need, best first
//   node skill-gateway.mjs list             # every indexed skill, name and description
//   node skill-gateway.mjs show <skill>     # the path and the first lines of that skill
//   node skill-gateway.mjs where            # which sources it reads, and which exist
//
// Local only: it reads the skill folders, writes one JSON file in the OpenCode state dir, and never
// touches the network. No dependency, no third party.
//
// Where it reads from is configuration, not code (USER, 2026-12-12): the repository copies come first,
// so the installer does not have to put anything in the home for the gateway to work.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = join(HERE, "config.json");
const STATE_DIR = join(homedir(), ".local", "state", "opencode");
const INDEX_FILE = join(STATE_DIR, "skills-index.json");

/** `~/x` and `$HOME/x` become absolute; anything else is taken as it is. */
function expand(path) {
  return path.replace(/^~(?=$|\/)/, homedir()).replace(/^\$HOME/, homedir());
}

function config() {
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    const sources = Array.isArray(parsed.sources) ? parsed.sources : [];
    return sources.map(expand);
  } catch {
    return [join(homedir(), ".config", "opencode", "skills")];
  }
}

/** The name and description of one SKILL.md, from its front matter when it has one. */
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
    // The description may sit on one long line, wrap over several, or be a YAML block (`>-`): all
    // three are read, because a skill whose description is not indexed cannot be found.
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

function build() {
  const skills = new Map();
  const seenIn = {};
  for (const source of config()) {
    if (!existsSync(source)) continue;
    for (const entry of readdirSync(source)) {
      const folder = join(source, entry);
      try {
        if (!statSync(folder).isDirectory()) continue;
      } catch {
        continue;
      }
      // First source wins: a skill present in the repository and in the mirror is read from the repo.
      if (skills.has(entry)) continue;
      const skill = describe(folder, entry);
      if (skill) {
        skills.set(entry, skill);
        seenIn[entry] = source;
      }
    }
  }
  const list = [...skills.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(
    INDEX_FILE,
    JSON.stringify({ builtAt: new Date().toISOString(), sources: config(), skills: list }, null, 1),
  );
  console.log(`${list.length} skills indexed into ${INDEX_FILE}`);
  for (const source of config()) {
    const count = Object.values(seenIn).filter((value) => value === source).length;
    console.log(`  ${existsSync(source) ? "read" : "missing"}: ${source}${count ? ` (${count})` : ""}`);
  }
}

function index() {
  if (!existsSync(INDEX_FILE)) {
    console.error("no index yet — run: node skill-gateway.mjs build");
    process.exit(1);
  }
  return JSON.parse(readFileSync(INDEX_FILE, "utf8")).skills ?? [];
}

/**
 * Scores one skill against a query.
 *
 * Deliberately simple and predictable: a term found in the name is worth more than one found in the
 * description, and the whole query as a phrase is worth most. No model, so an agent can reason about
 * why something came back — and nothing surprises when the index changes.
 */
function score(skill, terms, phrase) {
  let total = 0;
  const name = `${skill.id} ${skill.name}`.toLowerCase();
  const body = String(skill.description).toLowerCase();
  if (phrase.length > 0) {
    if (name.includes(phrase)) total += 10;
    if (body.includes(phrase)) total += 5;
  }
  for (const term of terms) {
    if (name.includes(term)) total += 4;
    else if (body.includes(term)) total += 2;
  }
  return total;
}

function search(query) {
  const phrase = query.toLowerCase().trim();
  const terms = phrase.split(/\s+/).filter((term) => term.length > 1);
  if (terms.length === 0) {
    console.error("give me something to look for");
    process.exit(1);
  }
  const found = index()
    .map((skill) => ({ skill, points: score(skill, terms, phrase) }))
    .filter((row) => row.points > 0)
    .sort((a, b) => b.points - a.points);
  if (found.length === 0) {
    console.log(`nothing matches "${query}" — run «list» to see everything`);
    return;
  }
  for (const { skill, points } of found.slice(0, 10)) {
    console.log(`[${points}] ${skill.id} — ${skill.description.slice(0, 140)}`);
    console.log(`     ${skill.path}`);
  }
}

function list() {
  for (const skill of index()) {
    console.log(`${skill.id.padEnd(32)} ${skill.description.slice(0, 110)}`);
  }
}

function show(id) {
  const skill = index().find((item) => item.id === id);
  if (!skill) {
    console.error(`no skill called ${id}`);
    process.exit(1);
  }
  const text = readFileSync(skill.path, "utf8");
  console.log(`${skill.name} — ${skill.path}\n`);
  console.log(text.slice(0, 4000));
}

function where() {
  for (const source of config()) {
    console.log(`${existsSync(source) ? "read" : "missing"}  ${source}`);
  }
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "build":
    build();
    break;
  case "search":
    search(rest.join(" "));
    break;
  case "list":
    list();
    break;
  case "show":
    show(rest[0] ?? "");
    break;
  case "where":
    where();
    break;
  default:
    console.log("usage: skill-gateway.mjs build | search <query> | list | show <skill> | where");
}
