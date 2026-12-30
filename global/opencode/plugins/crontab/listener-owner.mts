/**
 * Who owns the socket listening on a loopback port, read from the kernel's TCP tables.
 *
 * Measured 2026-12-27: with OpenCode stopped, any local program that took its port received the
 * service password on the crontab's next minute. The password now goes only to a listener that
 * runs as this same user.
 */
import fs from "node:fs";

const LISTEN_STATE = "0A";
const TCP_TABLES = ["/proc/net/tcp", "/proc/net/tcp6"];

/** The uid of the socket listening on `port` in these /proc/net/tcp* texts, or null when none listens. */
export function listenerUid(tables: string[], port: number): number | null {
  const wanted = port.toString(16).toUpperCase().padStart(4, "0");
  for (const table of tables) {
    for (const line of table.split("\n").slice(1)) {
      const columns = line.trim().split(/\s+/);
      if (columns.length < 8 || columns[3] !== LISTEN_STATE) continue;
      if (columns[1].split(":").pop()?.toUpperCase() === wanted) return Number(columns[7]);
    }
  }
  return null;
}

/**
 * True when the listener at `url` runs as this user. Where the kernel tables cannot be read
 * (not Linux), the answer is true: the check exists only where it can be made.
 */
export function listenerIsOurs(url: string): boolean {
  return listenerOwner(url) === "ours";
}

/** Who listens at `url`: this user, another user, or nobody (the program is not running). */
export function listenerOwner(url: string): "ours" | "other" | "none" {
  if (typeof process.getuid !== "function") return "ours";
  const tables = TCP_TABLES.flatMap((file) => {
    try {
      return [fs.readFileSync(file, "utf8")];
    } catch {
      return [];
    }
  });
  if (tables.length === 0) return "ours";
  const uid = listenerUid(tables, Number(new URL(url).port || 80));
  if (uid === null) return "none";
  return uid === process.getuid() ? "ours" : "other";
}
