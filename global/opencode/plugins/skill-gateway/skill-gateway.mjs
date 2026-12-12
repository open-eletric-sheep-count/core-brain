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
const SYNONYMS_FILE = join(STATE_DIR, "skills-synonyms.json");
/** The system thesaurus, when the machine has one. English: the skills are described in English. */
const THESAURUS = "/usr/share/mythes/th_en_US_v2.dat";
const MAX_SYNONYMS = 6;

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

/**
 * Builds the synonym bridge from the system thesaurus, for the words the skills already use.
 *
 * The thesaurus is 18 MB and lists synonyms for everything; what matters here is the reverse edge —
 * «which words would a person type instead of this one». So it keeps only entries that point at a word
 * present in a skill, capped, which turns a huge file into a few thousand useful pairs. Absent
 * thesaurus, the file is written empty and the search simply has less reach.
 */
function buildSynonyms(skills) {
  const vocabulary = new Set();
  for (const skill of skills) {
    for (const word of fold(`${skill.id} ${skill.name} ${skill.description}`).split(" ")) {
      if (word.length > 2) vocabulary.add(word);
    }
  }
  const words = {};
  if (existsSync(THESAURUS)) {
    try {
      const lines = readFileSync(THESAURUS, "latin1").split("\n");
      for (const line of lines) {
        if (!line.includes("|")) continue;
        const parts = line.split("|");
        const head = fold(parts[0]).split(" ")[0];
        if (!head || head.length < 3) continue;
        const synonymsHere = [];
        for (const candidate of parts.slice(1)) {
          const word = fold(candidate).split(" ")[0];
          if (!word || !vocabulary.has(word)) continue;
          if (word === head) continue;
          if (!synonymsHere.includes(word)) synonymsHere.push(word);
          if (synonymsHere.length >= MAX_SYNONYMS) break;
        }
        if (synonymsHere.length > 0) words[head] = synonymsHere;
      }
    } catch {
      // A thesaurus that cannot be read only costs reach.
    }
  }
  writeFileSync(SYNONYMS_FILE, JSON.stringify({ builtAt: new Date().toISOString(), words }, null, 0));
  return Object.keys(words).length;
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
  const synonymCount = buildSynonyms(list);
  console.log(`  ${synonymCount} synonym bridge(s) from ${existsSync(THESAURUS) ? THESAURUS : "no thesaurus installed"}`);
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
 * description, the whole query as a phrase is worth most, and each term also tries its synonyms from
 * the system thesaurus. No model, so an agent can reason about why something came back.
 */
function score(skill, terms, phrase) {
  let total = 0;
  const name = fold(`${skill.id} ${skill.name}`);
  const body = fold(String(skill.description));
  const haystack = `${name} ${body}`;
  if (phrase.length > 0) {
    const folded = fold(phrase);
    if (name.includes(folded)) total += 10;
    if (body.includes(folded)) total += 5;
  }
  for (const term of terms) {
    if (name.includes(term)) {
      total += 4;
    } else if (body.includes(term)) {
      total += 2;
    } else if (similar(haystack, term)) {
      // A typo or a different ending still counts, but less than the word itself.
      total += 1;
    }
    for (const synonym of synonymsOf(term)) {
      if (name.includes(synonym)) total += 3;
      else if (body.includes(synonym)) total += 1;
    }
  }
  return total;
}

/** Lowercase, accents off, common English endings off: `Resizing` and `resize` become the same word. */
export function fold(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
    .map(stem)
    .join(" ");
}

/** Crude, on purpose: enough to join the forms a description and a question actually use. */
function stem(word) {
  if (word.length <= 4) return word;
  for (const suffix of ["ings", "ing", "ies", "ied", "es", "ed", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return word.slice(0, word.length - suffix.length);
    }
  }
  return word;
}

/** Trigrams of a word, padded, so a one-letter slip still lands close. */
function trigrams(word) {
  const padded = `  ${word} `;
  const grams = new Set();
  for (let index = 0; index + 3 <= padded.length; index += 1) {
    grams.add(padded.slice(index, index + 3));
  }
  return grams;
}

/** Whether `term` looks like a word of `text`: a whole-word near-miss by trigram overlap. */
function similar(text, term) {
  if (term.length < 4) return false;
  const wanted = trigrams(term);
  for (const word of text.split(" ")) {
    if (Math.abs(word.length - term.length) > 3) continue;
    const have = trigrams(word);
    let shared = 0;
    for (const gram of wanted) if (have.has(gram)) shared += 1;
    if (shared / wanted.size >= 0.6) return true;
  }
  return false;
}

/**
 * The synonyms the build took from the system thesaurus, for the words the skills actually use.
 *
 * Optional by design (USER, 2026-12-12): with no thesaurus installed the search still works, only
 * without the extra reach.
 */
let synonyms = null;

function synonymsOf(term) {
  if (synonyms === null) {
    try {
      const parsed = JSON.parse(readFileSync(SYNONYMS_FILE, "utf8"));
      synonyms = parsed.words ?? {};
    } catch {
      synonyms = {};
    }
  }
  return synonyms[term] ?? [];
}

/** The ranked skills for a query — what both the CLI and the tool return. */
export function findSkills(query, limit = 10) {
  const phrase = String(query ?? "").toLowerCase().trim();
  const terms = fold(query ?? "").split(/\s+/).filter((term) => term.length > 1);
  if (terms.length === 0) return [];
  return index()
    .map((skill) => ({ skill, points: score(skill, terms, phrase) }))
    .filter((row) => row.points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit);
}

function search(query) {
  const found = findSkills(query, 10);
  if (found.length === 0) {
    console.log(`nothing matches "${query}" — run «list» to see everything`);
    return;
  }
  const terms = fold(query).split(/\s+/).filter((term) => term.length > 1);
  if (terms.length === 0) {
    console.log(`nothing matches "${query}" — run «list» to see everything`);
    return;
  }
  for (const { skill } of found) {
    console.log(`${skill.id}\n  ${skill.description}\n  ${skill.path}\n`);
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
// Only act as a CLI when run directly: the plugin imports this file for `findSkills`.
const executedDirectly = process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (executedDirectly) switch (command) {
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
