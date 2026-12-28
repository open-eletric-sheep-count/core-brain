// The key the core-brain service asks of every caller. The port is open to every user of the machine;
// the key lives in a file only its owner can read, so a request that carries it comes from that user.
// The installer writes the file (installer/service-token.mjs); the service reads it on every request,
// so a new key works at once, without a restart.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";

export const TOKEN_FILE_NAME = "service-token";

// A client reads the key when its session starts, so a session opened before the key was installed or
// changed is refused until it restarts (measured 2026-12-28: a Claude Code session from 2026-12-24).
export const RESET_HINT = "The core-brain service refused this call: its key is missing or wrong. " +
  "Most often this session started before the key was installed or changed, and a restart fixes it. " +
  "If the USER still wants Core Brain in this session, ask the USER to restart it: in OpenCode, restart OpenCode; " +
  "in Claude Code, restart this session (claude --resume keeps the conversation), and every other session opened " +
  "before the change. Do not make a new key for this. Only if the key leaked or its file is gone: reinstall " +
  "Core Brain or run: npx @oesc/core-brain reset-token — then restart them the same way. " +
  "Memories, schedules and skills are kept.";

export function tokenFile(home: string = process.env.CORE_BRAIN_HOME || join(homedir(), ".config", "core-brain")): string {
  return join(home, TOKEN_FILE_NAME);
}

export function readToken(file: string = tokenFile()): string | null {
  try {
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function authorizationHeader(file: string = tokenFile()): Record<string, string> {
  const token = readToken(file);
  return token ? { authorization: `Bearer ${token}` } : {};
}

export function carriesToken(header: string | undefined, file: string = tokenFile()): boolean {
  const expected = readToken(file);
  if (!expected || !header) return false;
  const given = Buffer.from(header.replace(/^Bearer\s+/i, "").trim());
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
