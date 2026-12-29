#!/usr/bin/env node
// skill-gateway — the index over the USER's own skills, and the search that reads it.
//
// The problem it answers (USER, 2026-12-11): every installed skill's description is injected into every
// agent's context, whatever the task. With more than fifty skills that is a tax on all of them, and the
// alternative offered by others — hiding skills from the list — breaks the dispatches whose brief names
// a skill. So instead of hiding, this builds a small local index and lets an agent ASK for what fits.
//
//   node skill-gateway.mts build            # index every configured source into the state dir
//   node skill-gateway.mts search "pdf"     # the skills that answer a need, best first
//   node skill-gateway.mts list             # every indexed skill, name and description
//   node skill-gateway.mts show <skill>     # the path and the first lines of that skill
//   node skill-gateway.mts where            # which sources it reads, and which exist
//
// Local only: it reads the skill folders, writes one JSON file in the OpenCode state dir, and never
// touches the network. No dependency, no third party.
//
// Where it reads from is configuration, not code (USER, 2026-12-12): the repository copies come first,
// so the installer does not have to put anything in the home for the gateway to work.

import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = join(HERE, "config.json");
/** The hub serves every client, so its index lives in the core-brain home, not in a client's folder (USER, 2026-12-24). */
const HUB_DIR = process.env.CORE_BRAIN_HOME || join(homedir(), ".config", "core-brain");
export const INDEX_FILE = join(HUB_DIR, "skills-index.json");
/** Where the installer puts the skills when the config names no folder. */
export const DEFAULT_SKILLS_DIR = join(HUB_DIR, "skills");
const SYNONYMS_FILE = join(HUB_DIR, "skills-synonyms.json");
/** One JSON line per search: what was asked and what came back (USER, 2026-12-24). */
export const SEARCH_LOG = join(HUB_DIR, "logs", "skill-search.jsonl");
/** One JSON line per skill loaded, by any of the ways a client loads one (USER, 2026-12-24). */
export const LOAD_LOG = join(HUB_DIR, "logs", "skill-load.jsonl");
/**
 * One JSON line per USER message (time, client, session; never the text), always on: the yardstick
 * that turns the other logs into proportions (USER, 2026-12-24).
 */
export const MESSAGE_LOG = join(HUB_DIR, "logs", "messages.jsonl");
/** One JSON line per message the passive search looked at, with what it suggested (USER, 2026-12-24). */
export const PASSIVE_LOG = join(HUB_DIR, "logs", "skill-passive.jsonl");
/** The system thesaurus, when the machine has one. English: the skills are described in English. */
const THESAURUS = "/usr/share/mythes/th_en_US_v2.dat";
const MAX_SYNONYMS = 6;

/** One indexed skill. */
export interface Skill {
  id: string;
  name: string;
  description: string;
  path: string;
}

/** One search hit. */
export interface Hit {
  skill: Skill;
  points: number;
}

/** One permission rule, as OpenCode stores it. */
export interface Rule {
  action: string;
  resource: string;
  effect: string;
}

/** `~/x` and `$HOME/x` become absolute; anything else is taken as it is. */
function expand(path: string): string {
  return path.replace(/^~(?=$|\/)/, homedir()).replace(/^\$HOME/, homedir());
}

function config(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    const sources: string[] = Array.isArray(parsed.sources) ? parsed.sources.map(String) : [];
    return sources.map(expand);
  } catch {
    return [DEFAULT_SKILLS_DIR];
  }
}

/**
 * Whether `path` is the manifest of skill `id` in one of `sources`: `<source>/<id>/SKILL.md`, nothing else.
 * Measured 2026-12-27: an index row pointing at any file made skills_load print that file.
 */
export function isSkillManifest(path: string, id: string, sources: string[] = config()): boolean {
  return sources.some((source) => resolve(path) === join(resolve(source), id, "SKILL.md"));
}

/** The name and description of one SKILL.md, from its front matter when it has one. */
export function describe(folder: string, id: string): Skill | null {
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
      const parts: string[] = [];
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
  return { id, name, description: unquoted(description), path: manifest };
}

/** A YAML scalar written in quotes (needed when the text holds `: `) is indexed without them. */
export function unquoted(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

/**
 * Builds the synonym bridge from the system thesaurus, for the words the skills already use.
 *
 * The thesaurus is 18 MB and lists synonyms for everything; what matters here is the reverse edge —
 * «which words would a person type instead of this one». So it keeps only entries that point at a word
 * present in a skill, capped, which turns a huge file into a few thousand useful pairs. Absent
 * thesaurus, the file is written empty and the search simply has less reach.
 */
function buildSynonyms(skills: Skill[]): number {
  const vocabulary = new Set<string>();
  for (const skill of skills) {
    for (const word of fold(`${skill.id} ${skill.name} ${skill.description}`).split(" ")) {
      if (word.length > 2) vocabulary.add(word);
    }
  }
  const words: Record<string, string[]> = {};
  if (existsSync(THESAURUS)) {
    try {
      const lines = readFileSync(THESAURUS, "latin1").split("\n");
      for (const line of lines) {
        if (!line.includes("|")) continue;
        const parts = line.split("|");
        const head = fold(parts[0]).split(" ")[0];
        if (!head || head.length < 3) continue;
        const synonymsHere: string[] = [];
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

function build(): void {
  const skills = new Map<string, Skill>();
  const seenIn: Record<string, string> = {};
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
      if (!skill) console.warn(`  skipped ${folder}: no SKILL.md, so the skill cannot be found`);
      if (skill) {
        skills.set(entry, skill);
        seenIn[entry] = source;
      }
    }
  }
  const list = [...skills.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (!existsSync(HUB_DIR)) mkdirSync(HUB_DIR, { recursive: true });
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

export function index(): Skill[] {
  if (!existsSync(INDEX_FILE)) {
    console.error("no index yet — run: node skill-gateway.mts build");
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
function score(skill: Skill, terms: string[], phrase: string): number {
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
export function fold(text: string): string {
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
function stem(word: string): string {
  if (word.length <= 4) return word;
  for (const suffix of ["ings", "ing", "ies", "ied", "es", "ed", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return word.slice(0, word.length - suffix.length);
    }
  }
  return word;
}

/** Trigrams of a word, padded, so a one-letter slip still lands close. */
function trigrams(word: string): Set<string> {
  const padded = `  ${word} `;
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= padded.length; index += 1) {
    grams.add(padded.slice(index, index + 3));
  }
  return grams;
}

/** Whether `term` looks like a word of `text`: a whole-word near-miss by trigram overlap. */
function similar(text: string, term: string): boolean {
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
let synonyms: Record<string, string[]> | null = null;

function synonymsOf(term: string): string[] {
  if (synonyms === null) {
    try {
      const parsed = JSON.parse(readFileSync(SYNONYMS_FILE, "utf8"));
      synonyms = (parsed.words ?? {}) as Record<string, string[]>;
    } catch {
      synonyms = {};
    }
  }
  return synonyms?.[term] ?? [];
}

/**
 * The ranked skills for a query — what both the CLI and the tool return. `visible` drops the skills the
 * caller may not see BEFORE the limit is applied, so a hidden skill never costs a visible one its place.
 */
export function findSkills(
  query: string | null | undefined,
  limit = 10,
  visible: (id: string) => boolean = () => true,
): Hit[] {
  const phrase = String(query ?? "").toLowerCase().trim();
  const terms = fold(query ?? "").split(/\s+/).filter((term) => term.length > 1);
  if (terms.length === 0) return [];
  return index()
    .filter((skill) => visible(skill.id))
    .map((skill) => ({ skill, points: score(skill, terms, phrase) }))
    .filter((row) => row.points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit);
}

export interface SearchEvent { client: string; session?: string; query: string; hits: Hit[] }
/** `via` is the tool that loaded it: skills_load (the hub), skill (OpenCode's own), Skill (Claude Code's own). */
export interface LoadEvent { client: string; session?: string; skill: string; via: string; found?: boolean }

/** A failure to write a log never fails the tool. */
export function appendRow(file: string, row: object): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n");
  } catch (error) {
    console.error(`[skill-gateway] ${file} not written: ${(error as Error)?.message ?? error}`);
  }
}

export function logSkillSearch({ hits, ...event }: SearchEvent, file = SEARCH_LOG): void {
  appendRow(file, { ...event, hits: hits.map(({ skill, points }) => ({ id: skill.id, points })) });
}

export interface MessageEvent { client: string; session?: string; subagent?: boolean }

export function logMessage(event: MessageEvent, file = MESSAGE_LOG): void {
  appendRow(file, event);
}

/** Logs a Claude Code / Codex `UserPromptSubmit`; every other hook event is ignored. */
export function logHookMessage(input: any, client: string): void {
  if (input?.hook_event_name !== "UserPromptSubmit") return;
  logMessage({ client, ...(input.session_id ? { session: String(input.session_id) } : {}) });
}

export function logSkillLoad(event: LoadEvent, file = LOAD_LOG): void {
  appendRow(file, event);
}

/**
 * Whether a permission pattern matches a value, the way OpenCode matches it
 * (`packages/core/src/util/wildcard.ts`): `*` is any run of characters, `?` one character, the rest is
 * literal, and a pattern ending in " *" also matches without that tail.
 */
export function wildcardMatch(value: unknown, pattern: unknown): boolean {
  let escaped = String(pattern)
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?";
  return new RegExp("^" + escaped + "$", "s").test(String(value).replaceAll("\\", "/"));
}

/**
 * The effect the permission rules give to loading one skill — what OpenCode's `skill` tool asks for
 * (`action: "skill"`, resource = the skill id). The last rule that matches wins, as in OpenCode; with no
 * matching rule the answer is "ask". `rules` is the agent's ruleset followed by the session's.
 */
export function skillEffect(rules: unknown, skillId: string): string {
  let effect = "ask";
  for (const rule of (Array.isArray(rules) ? rules : []) as Partial<Rule>[]) {
    if (rule && typeof rule.effect === "string" && wildcardMatch("skill", rule.action) && wildcardMatch(skillId, rule.resource)) effect = rule.effect;
  }
  return effect;
}

function search(query: string): void {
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

function list(): void {
  for (const skill of index()) {
    console.log(`${skill.id.padEnd(32)} ${skill.description.slice(0, 110)}`);
  }
}

function show(id: string): void {
  const skill = index().find((item) => item.id === id);
  if (!skill) {
    console.error(`no skill called ${id}`);
    process.exit(1);
  }
  const text = readFileSync(skill.path, "utf8");
  console.log(`${skill.name} — ${skill.path}\n`);
  console.log(text.slice(0, 4000));
}

function where(): void {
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
    console.log("usage: skill-gateway.mts build | search <query> | list | show <skill> | where");
}
