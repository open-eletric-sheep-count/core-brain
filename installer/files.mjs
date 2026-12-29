// The plan of an installation: every file it would write, held in memory until it is applied at once.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";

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

export class Plan {
  constructor() {
    this.changes = new Map();
    this.secrets = new Set();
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
      else if (entry.isFile()) this.write(to, readFileSync(from));
    }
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
