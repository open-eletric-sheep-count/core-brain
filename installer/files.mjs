// The plan of an installation: every file it would write, held in memory until it is applied at once.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { CONFIG_FILE_NAME, mergedConfigBytes } from "./config-merge.mjs";

const SKIPPED = new Set([".git", "node_modules", "__pycache__", ".venv"]);

export function encodeJson(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + "\n");
}

export function readJsonObject(file) {
  if (!existsSync(file)) return {};
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected a JSON object: ${file}`);
  }
  return value;
}

// Drops line and block comments outside strings: OpenCode reads its opencode.json as JSONC.
function withoutComments(text) {
  return text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, string) => string ?? "");
}

/**
 * A client's own JSON file as it is on disk: `problem` is "comments" when it only reads without its
 * comments (writing it back would lose them) and "invalid" when it does not read at all.
 */
export function readClientJson(file) {
  if (!existsSync(file)) return { value: {}, problem: null };
  const text = readFileSync(file, "utf8");
  const asObject = (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value : null);
  try {
    const value = asObject(JSON.parse(text));
    return value ? { value, problem: null } : { value: null, problem: "invalid" };
  } catch {
    try {
      const value = asObject(JSON.parse(withoutComments(text)));
      return value ? { value, problem: "comments" } : { value: null, problem: "invalid" };
    } catch {
      return { value: null, problem: "invalid" };
    }
  }
}

export const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class Plan {
  constructor() {
    this.changes = new Map();
    this.secrets = new Set();
    this.notes = [];
    this.shipped = new Set();
  }

  /**
   * Files an earlier install created under `roots` that this package no longer ships (USER, 2026-12-30:
   * a skill removed from the package stayed in the home). A config.json holds the user's values and stays;
   * a file that is not in `previousCreated` was made by the user and is never looked at.
   */
  leftovers(previousCreated, roots) {
    const under = (file) => roots.some((root) => file.startsWith(path.resolve(root) + path.sep));
    return [...new Set(previousCreated.map((file) => path.resolve(file)))].filter((file) =>
      under(file) && !this.shipped.has(file) && !this.changes.has(file) && path.basename(file) !== CONFIG_FILE_NAME
      && existsSync(file) && lstatSync(file).isFile());
  }

  /** Something the user must do by hand; the report lists it. */
  note(message) {
    this.notes.push(message);
  }

  /** A file that holds the service key: only its owner may read it, whatever mode it had. */
  writeSecret(file, content) {
    this.write(file, content);
    this.secrets.add(path.resolve(file));
  }

  write(file, content) {
    this.changes.set(path.resolve(file), Buffer.isBuffer(content) ? content : Buffer.from(content));
  }

  /** Keeps a file the user already has: written only when it does not exist yet. */
  writeIfMissing(file, content) {
    if (!existsSync(file)) this.write(file, content);
  }

  copyTree(source, destination) {
    if (!existsSync(source) || !statSync(source).isDirectory()) {
      throw new Error(`Source directory not found: ${source}`);
    }
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const from = path.join(source, entry.name);
      const to = path.join(destination, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Source contains a symbolic link: ${from}`);
      if (entry.isDirectory()) this.copyTree(from, to);
      else if (entry.isFile()) this.copyFile(from, to);
    }
  }

  /** A config.json the user already has is joined with the shipped one (config-merge.mjs), never replaced. */
  copyFile(from, to) {
    this.shipped.add(path.resolve(to));
    const shipped = readFileSync(from);
    if (path.basename(to) !== CONFIG_FILE_NAME || !existsSync(to)) return this.write(to, shipped);
    const merged = mergedConfigBytes(readFileSync(to), shipped);
    if (merged) this.write(to, merged);
  }

  /** Only what differs from the disk: an unchanged file is never rewritten (a rewrite makes OpenCode reload). */
  pending() {
    const pending = new Map();
    for (const [file, content] of this.changes) {
      if (existsSync(file) && !lstatSync(file).isFile()) throw new Error(`Destination is not a regular file: ${file}`);
      if (!existsSync(file) || !readFileSync(file).equals(content)) pending.set(file, content);
    }
    return pending;
  }

  /** Writes everything or nothing: a failure puts back what was already written. */
  apply() {
    const pending = this.pending();
    const before = new Map();
    for (const file of pending.keys()) {
      before.set(file, existsSync(file) ? { content: readFileSync(file), mode: statSync(file).mode & 0o777 } : null);
    }
    const written = [];
    try {
      for (const [file, content] of pending) {
        const old = before.get(file);
        const mode = this.secrets.has(file) ? 0o600 : old ? old.mode : /\.(json|toml)$/.test(file) ? 0o600 : 0o644;
        atomicWrite(file, content, mode);
        written.push(file);
      }
    } catch (failure) {
      for (const file of written.reverse()) {
        const old = before.get(file);
        if (old) atomicWrite(file, old.content, old.mode);
        else rmSync(file, { force: true });
      }
      throw failure;
    }
    return { written, created: written.filter((file) => before.get(file) === null) };
  }
}

/**
 * Writes through a fresh temporary file and renames it over `file`. Audit 2026-12-27 (hardening): the
 * temporary name was predictable and opened following symlinks; it is now random and created exclusively
 * (O_EXCL), its mode set on the open descriptor, and folders the write creates are private (0700).
 */
export function atomicWrite(file, content, mode = 0o644) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(file), `.oesc-${randomBytes(8).toString("hex")}-${path.basename(file)}`);
  const descriptor = openSync(temporary, "wx", mode);
  try {
    writeSync(descriptor, content);
    fchmodSync(descriptor, mode);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, file);
}

/**
 * `"<path>"` for a command line run by a shell or cmd.exe. Audit 2026-12-27 (hardening): paths went
 * unescaped into the Claude Code hook and the Windows task, so `$(…)`, a quote or `%` became code.
 */
export function quotedPath(file) {
  if (/["$`%\r\n]/.test(file)) {
    throw new Error(`the path ${file} cannot be quoted in a command (it holds " $ \` % or a line break): install from a folder without them`);
  }
  return `"${file}"`;
}
