// launch-rules.ts — the pure rules of agent-model-guard: no I/O, no host, testable alone.

import path from "node:path";

export interface EngineLimits {
  /** Levels a launch chain may reach: 1 = a subagent may not launch another. */
  maxDepth: number;
  /** Child sessions one session may have alive at once on this engine. */
  maxChildren: number;
}

export interface SessionRow {
  id?: string;
  parentID?: string;
  model?: { providerID?: string };
  time?: { created?: number; busy?: number; idle?: number };
}

/** A launch allowed but whose child the service may not list yet (measured: it appears ~4 ms later). */
export interface Reservation {
  engine: string;
  at: number;
}

export type Refusal = "depth" | "children";

export const RESERVATION_TTL_MS = 30_000;
/** Clock slack between the plugin and the service when matching a child to its reservation. */
const MATCH_SLACK_MS = 1_000;

export function limitsOf(value: unknown): EngineLimits | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const positive = (n: unknown): number | undefined => (typeof n === "number" && n >= 1 ? Math.floor(n) : undefined);
  const depth = positive(row.maxDepth);
  const children = positive(row.maxChildren) ?? positive(row.maxConcurrent);
  if (depth === undefined && children === undefined) return undefined;
  return { maxDepth: depth ?? Infinity, maxChildren: children ?? Infinity };
}

/** Keys lowercased once; an entry without any valid limit is dropped. */
export function enginesOf(value: unknown): Record<string, EngineLimits> {
  const table: Record<string, EngineLimits> = {};
  if (value === null || typeof value !== "object") return table;
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    const limits = limitsOf(raw);
    if (limits !== undefined) table[name.toLowerCase()] = limits;
  }
  return table;
}

/** Exact match, case ignored: `opencode` must never catch `opencode-go`. No entry = no limit. */
export function limitsFor(engines: Record<string, EngineLimits>, engine: string | undefined): EngineLimits | undefined {
  if (engine === undefined || engine.length === 0) return undefined;
  return engines[engine.toLowerCase()];
}

export function engineOfRow(row: SessionRow): string | undefined {
  const provider = row.model?.providerID;
  return typeof provider === "string" && provider.length > 0 ? provider : undefined;
}

/** Alive while the last run has not come back to idle: no idle yet, or busy after idle. */
export function isAlive(row: SessionRow): boolean {
  const busy = row.time?.busy;
  const idle = row.time?.idle;
  if (typeof idle !== "number") return true;
  return typeof busy === "number" && busy > idle;
}

function sameEngine(a: string | undefined, b: string): boolean {
  return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

export function aliveOn(children: SessionRow[], engine: string): SessionRow[] {
  return children.filter((row) => sameEngine(engineOfRow(row), engine) && isAlive(row));
}

/**
 * The reservations still waiting for their child: expired ones are dropped, and each child on the
 * engine created at or after a reservation fulfils at most one of them.
 */
export function openReservations(
  reservations: Reservation[],
  children: SessionRow[],
  now: number,
): Reservation[] {
  const fresh = reservations.filter((r) => now - r.at < RESERVATION_TTL_MS).sort((a, b) => a.at - b.at);
  const unclaimed = children
    .filter((row) => typeof row.time?.created === "number")
    .sort((a, b) => (a.time!.created as number) - (b.time!.created as number));
  const open: Reservation[] = [];
  for (const reservation of fresh) {
    const index = unclaimed.findIndex(
      (row) => sameEngine(engineOfRow(row), reservation.engine) && (row.time!.created as number) >= reservation.at - MATCH_SLACK_MS,
    );
    if (index >= 0) unclaimed.splice(index, 1);
    else open.push(reservation);
  }
  return open;
}

/** Levels above `sessionID`: 0 for a top-level session. A cycle or an unknown parent stops the walk. */
export async function depthOf(
  sessionID: string,
  parentOf: (id: string) => Promise<string | undefined>,
): Promise<number> {
  const seen = new Set<string>([sessionID]);
  let depth = 0;
  let current = sessionID;
  for (;;) {
    const parent = await parentOf(current);
    if (parent === undefined || parent.length === 0 || seen.has(parent)) return depth;
    seen.add(parent);
    depth += 1;
    current = parent;
  }
}

/** The rule itself: depth first, then the children alive or reserved on the engine. */
export function judge(input: { depth: number; running: number; limits: EngineLimits }): Refusal | undefined {
  if (input.depth + 1 > input.limits.maxDepth) return "depth";
  if (input.running >= input.limits.maxChildren) return "children";
  return undefined;
}

// ── options: shared by the plugin and `guard.mts help`, so the help prints what the plugin enforces ──

export interface ResolvedOptions {
  enabled: boolean;
  launchActions: string[];
  launchTools: string[];
  maxLaunchMinutes: number;
  configPaths: string[];
  /** Provider id (case ignored, exact) -> limits. No entry = no limit. */
  engines: Record<string, EngineLimits>;
}

export const DEFAULTS: ResolvedOptions = {
  enabled: true,
  launchActions: ["task", "subagent"],
  launchTools: ["task", "subagent"],
  maxLaunchMinutes: 30,
  configPaths: [],
  // No limits by default (USER, 2026-12-12): this plugin ships in a public framework, and a default
  // that refuses launches would break the flows of people who never asked for a guard.
  engines: {},
};

export function resolveOptions(raw: Record<string, unknown> | undefined): ResolvedOptions {
  const o = raw ?? {};
  const list = (value: unknown, fallback: string[]): string[] => {
    if (Array.isArray(value)) {
      const items = value.filter((v): v is string => typeof v === "string" && v.length > 0);
      return items.length > 0 ? items : fallback;
    }
    return fallback;
  };
  const minutes = typeof o.maxLaunchMinutes === "number" && o.maxLaunchMinutes > 0 ? o.maxLaunchMinutes : DEFAULTS.maxLaunchMinutes;
  return {
    enabled: o.enabled === undefined ? DEFAULTS.enabled : o.enabled === true,
    launchActions: list(o.launchActions, DEFAULTS.launchActions),
    launchTools: list(o.launchTools, DEFAULTS.launchTools),
    maxLaunchMinutes: minutes,
    configPaths: list(o.configPaths, DEFAULTS.configPaths),
    engines: enginesOf(o.engines),
  };
}

export const CONFIG_SECTION = "agentModelGuard";

/** core-brain's global config: `$CORE_BRAIN_HOME/config.json`, else `<home>/.config/core-brain/config.json`. */
export function configFileFor(env: Record<string, string | undefined>, home: string): string {
  return path.join(env.CORE_BRAIN_HOME ?? path.join(home, ".config", "core-brain"), "config.json");
}

/** The guard's section of a parsed config document; anything else answers `{}` (no limits). */
export function sectionOf(doc: unknown): Record<string, unknown> {
  if (doc === null || typeof doc !== "object") return {};
  const section = (doc as Record<string, unknown>)[CONFIG_SECTION];
  return section !== null && typeof section === "object" ? (section as Record<string, unknown>) : {};
}
