// Tells every session that was already open when the service key changed that it must restart:
// such a session keeps the old key and Core Brain refuses it. Once per session and key change.
// The key's file time is the moment of the change; the time a session was first seen stands for its start.

import { closeSync, existsSync, mkdirSync, openSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TOKEN_FILE_NAME } from "./service-token.mts";

export const KEY_CHANGE_MARKER = "[core-brain:key-change]";

export type Client = "opencode" | "claude" | "codex";

const dataRoot = () => process.env.CORE_BRAIN_HOME || join(homedir(), ".config", "core-brain");
const safeName = (session: string) => session.replace(/[^\w.-]/g, "_");

const RESTART: Record<Client, string> = {
  opencode: "restart OpenCode (close it and open it again); the conversations are kept",
  claude: "restart this Claude Code session (`claude --resume` keeps the conversation)",
  codex: "restart this Codex session",
};

function modifiedAt(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function createOnce(file: string): boolean {
  try {
    closeSync(openSync(file, "wx"));
    return true;
  } catch {
    return false;
  }
}

/** When this session was first seen; the first call records it. */
function firstSeen(session: string): number {
  const folder = join(dataRoot(), "sessions-seen");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, safeName(session));
  if (!existsSync(file)) createOnce(file);
  return modifiedAt(file) ?? Date.now();
}

/** Claims the notice of the key change at `changedAt` for `session`; only the first caller wins. */
function claim(changedAt: number, session: string): boolean {
  const folder = join(dataRoot(), "key-change-notices", String(Math.floor(changedAt)));
  mkdirSync(folder, { recursive: true });
  return createOnce(join(folder, safeName(session)));
}

/** The notice for one session, or "" — only for a main session first seen before the key last changed. */
export function keyChangeNotice(input: { session: string; main: boolean; client: Client }): string {
  if (!input.main || !input.session) return "";
  const seen = firstSeen(input.session);
  const changedAt = modifiedAt(join(dataRoot(), TOKEN_FILE_NAME));
  if (changedAt === null || seen >= changedAt || !claim(changedAt, input.session)) return "";
  return [
    `${KEY_CHANGE_MARKER} Core Brain's service key changed at ${new Date(changedAt).toISOString()}, after this session started.`,
    "This session still holds the old key, so Core Brain's tools and memory stop answering here.",
    `Tell the USER, in their language, that a new key was made and that to use Core Brain here they must ${RESTART[input.client]}.`,
    "The USER does not need to do anything with the key itself. Memories, schedules and skills are kept.",
  ].join("\n");
}
