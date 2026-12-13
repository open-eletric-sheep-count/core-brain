// opencode-agent-model-guard — OpenCode V2 plugin.
//
// OpenCode only. Per-engine launch limits (`agentModelGuard.engines` in core-brain's global config). A launch is refused when, on the engine the CHILD
// will run on, the chain would pass `maxDepth` or the launching session already has `maxChildren`
// children alive (or reserved) there. An engine without an entry is not limited.
//
// The child's engine: the target agent's declared model, or — when it declares none and inherits —
// the launching session's current model. Measured 2026-12-13 over 314 children: 112 ran on another
// provider than their parent, and the declared model predicted 201 of 201.
//
// The counts come from the OpenCode service (`GET /api/session`), never from memory: four earlier
// designs that inferred them from the tool hooks all failed. Without the service, the launch passes.
//
// Facts from the dump of 2026-09-20T00:45:08Z:
//   * the launch tool id is `subagent` and the permission action is `subagent`;
//   * the permission event carries the TARGET agent as `resources: ["ARCHITECT"]`
//     and the emitting message as `source.messageID` / `source.id` (call id);
//   * `ctx.agent.get` returns the agent WRAPPED, so the agents' declared models are read from the
//     config file on disk (`agents.<NAME>.model`), with the agent API only as a fallback.
//
// Module shape: default export is a PLAIN OBJECT { id, setup } — same shape as the
// sibling `plugins/opencode-anti-loop`, which is the proven loader contract here
// (no runtime import of "@opencode-ai/plugin": the resolvable copy is a stale V1
// package). State lives in a process-global object, so the many instances V2
// creates (one per location, measured: 8 per reload) share one truth and a launch
// can never be counted twice.

import {
  aliveOn,
  engineOfRow,
  depthOf,
  enginesOf,
  judge,
  limitsFor,
  openReservations,
  type EngineLimits,
  type Reservation,
  type SessionRow,
} from "./launch-rules.ts";

type Effect = "allow" | "ask" | "deny";

interface ToolEvent {
  tool: string;
  sessionID?: string;
  agent?: string;
  messageID?: string;
  id?: string;
  input?: Record<string, unknown>;
  status?: "completed" | "error" | "cancelled";
}

interface PermissionEvaluation {
  readonly sessionID: string;
  readonly agent?: string;
  readonly action: string;
  readonly resources?: readonly string[];
  readonly metadata?: Record<string, unknown>;
  readonly source?: { type: string; messageID?: string; id?: string };
  effect: Effect;
  message?: string;
}

interface Registration {
  dispose(): Promise<void> | void;
}

interface PluginContext {
  options?: Record<string, unknown>;
  agent?: {
    list?: () => Promise<unknown>;
    get?: (input: { agentID: string }) => Promise<unknown>;
  };
  session?: { get?: (input: { sessionID: string }) => Promise<unknown> };
  tool?: { hook?: (name: "execute.before" | "execute.after", cb: (event: ToolEvent) => Promise<void> | void) => Promise<Registration> };
  permission?: { hook?: (name: "evaluate", cb: (event: PermissionEvaluation) => Promise<void> | void) => Promise<Registration> };
}

interface ResolvedOptions {
  enabled: boolean;
  launchActions: string[];
  launchTools: string[];
  maxLaunchMinutes: number;
  configPaths: string[];
  /** Provider id (case ignored, exact) -> limits. No entry = no limit. */
  engines: Record<string, EngineLimits>;
}

interface AgentFacts {
  provider?: string;
  mode?: string;
}

interface InflightRecord {
  callID: string;
  sessionID: string;
  messageID?: string;
  target: string;
  startedAt: number;
}

interface GuardState {
  inflight: Map<string, InflightRecord>;
  /** callID -> target agent learned in the tool hook. */
  targets: Map<string, string>;
  /** agent id -> facts read from the config file. */
  agents: Map<string, AgentFacts>;
  agentsLoadedAt: number;
  actionsSeen: Set<string>;
  launchDumped: boolean;
  /** sessionID -> parentID; a parent never changes, so it is cached once read. */
  parents: Map<string, string>;
  /** launching sessionID -> launches allowed whose child the service does not list yet. */
  reservations: Map<string, Reservation[]>;
  /** launching sessionID -> tail of the queue that serializes its launch checks. */
  locks: Map<string, Promise<void>>;
}

const STATE_KEY = "__opencodeAgentModelGuardState";

const DEFAULTS: ResolvedOptions = {
  enabled: true,
  launchActions: ["task", "subagent"],
  launchTools: ["task", "subagent"],
  maxLaunchMinutes: 30,
  configPaths: [],
  // No limits by default (USER, 2026-12-12): this plugin ships in a public framework, and a default
  // that refuses launches would break the flows of people who never asked for a guard.
  engines: {},
};

function stateFor(): GuardState {
  const g = globalThis as unknown as Record<string, unknown>;
  const existing = g[STATE_KEY] as GuardState | undefined;
  if (existing !== undefined) return existing;
  const fresh: GuardState = {
    inflight: new Map(),
    targets: new Map(),
    agents: new Map(),
    agentsLoadedAt: 0,
    actionsSeen: new Set(),
    launchDumped: false,
    parents: new Map(),
    reservations: new Map(),
    locks: new Map(),
  };
  g[STATE_KEY] = fresh;
  return fresh;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/** Unwraps `{ agent } / { session } / { info }` envelopes the private API may return. */
function unwrap(value: unknown, keys: string[]): Record<string, unknown> | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  for (const key of keys) {
    const inner = asRecord(record[key]);
    if (inner !== undefined) return inner;
  }
  return record;
}

/** Provider id out of "SGLang/x#v", {providerID,id}, {provider}, nested {model}. */
function providerOf(value: unknown): string | undefined {
  if (typeof value === "string") {
    const head = value.split("/")[0];
    return head.length > 0 ? head : undefined;
  }
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const direct = asString(record.providerID) ?? asString(record.provider);
  if (direct !== undefined) return direct;
  const nested = providerOf(record.model);
  if (nested !== undefined) return nested;
  return undefined;
}

function resolveOptions(raw: Record<string, unknown> | undefined): ResolvedOptions {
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

const CONFIG_SECTION = "agentModelGuard";

/**
 * The `agentModelGuard` section of core-brain's global config — `$CORE_BRAIN_HOME/config.json`, else
 * `~/.config/core-brain/config.json`. A missing file or section answers an empty object: no limits.
 */
async function globalSection(): Promise<{ file: string; section: Record<string, unknown> }> {
  const os = await import("node:os");
  const path = await import("node:path");
  const root = process.env.CORE_BRAIN_HOME ?? path.join(os.homedir(), ".config", "core-brain");
  const file = path.join(root, "config.json");
  try {
    const fs = await import("node:fs");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    return { file, section: asRecord(parsed[CONFIG_SECTION]) ?? {} };
  } catch {
    return { file, section: {} };
  }
}

const SERVICE_TIMEOUT_MS = 2_000;
const LIST_LIMIT = 500;

/**
 * GET on the local OpenCode service, the way the crontab plugin already does it: URL and password
 * from `service.json`, Basic auth. Only 127.0.0.1 is ever called. Any failure answers undefined.
 */
async function serviceGet(route: string): Promise<unknown> {
  try {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const file = process.env.OPENCODE_SERVICE_FILE ?? path.join(os.homedir(), ".local", "state", "opencode", "service.json");
    const service = JSON.parse(fs.readFileSync(file, "utf8")) as { url?: string; password?: string };
    if (!service.url || !service.password) return undefined;
    const base = new URL(service.url);
    if (base.hostname !== "127.0.0.1") return undefined;
    const auth = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`;
    const response = await fetch(new URL(route, base), {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const payload = (await response.json()) as { data?: unknown };
    return payload?.data;
  } catch {
    return undefined;
  }
}

async function sessionRow(sessionID: string, ctx: PluginContext): Promise<SessionRow | undefined> {
  const fromService = asRecord(await serviceGet(`/api/session/${encodeURIComponent(sessionID)}`));
  if (fromService !== undefined) return fromService as SessionRow;
  try {
    return unwrap(await ctx.session?.get?.({ sessionID }), ["session", "info"]) as SessionRow | undefined;
  } catch {
    return undefined;
  }
}

/** The sessions whose parent is `sessionID`, or undefined when the service cannot answer. */
async function childrenOf(sessionID: string): Promise<SessionRow[] | undefined> {
  const rows = await serviceGet(`/api/session?parentID=${encodeURIComponent(sessionID)}&limit=${LIST_LIMIT}`);
  if (!Array.isArray(rows)) return undefined;
  return (rows as SessionRow[]).filter((row) => row?.parentID === sessionID);
}

/** Runs the checks of one session one after the other, so two launches never read the same count. */
async function exclusive<T>(locks: Map<string, Promise<void>>, key: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const tail = previous.then(() => gate);
  locks.set(key, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (locks.get(key) === tail) locks.delete(key);
  }
}

function bannerChildren(engine: string, limits: EngineLimits, running: number): string {
  return (
    `[agent-model-guard] LAUNCH REFUSED — ${engine} allows ${limits.maxChildren} child session(s) alive per ` +
    `session, and THIS session already has ${running} on ${engine}. AWAIT one of them before launching the ` +
    `next. Launching from another session is NOT affected. The limit lives in the plugin's «engines» map.`
  );
}

function bannerDepth(engine: string, limits: EngineLimits): string {
  return (
    `[agent-model-guard] LAUNCH REFUSED — depth limit. On ${engine} a chain may go ${limits.maxDepth} level(s) ` +
    `deep, and this session is already there. Do NOT retry and do NOT work around it: finish your own ` +
    `deliverable and return it to the session that launched you, which launches the next agent.`
  );
}

function matches(value: string, list: string[]): boolean {
  const needle = value.toLowerCase();
  return list.some((item) => item.toLowerCase() === needle);
}

function targetFromInput(input: Record<string, unknown> | undefined): string | undefined {
  if (input === undefined) return undefined;
  return (
    asString(input.subagent_type) ??
    asString(input.subagentType) ??
    asString(input.agent) ??
    asString(input.agentID) ??
    asString(input.name)
  );
}

function stale(record: InflightRecord, options: ResolvedOptions): boolean {
  return Date.now() - record.startedAt > options.maxLaunchMinutes * 60_000;
}

function log(line: string): void {
  void (async () => {
    try {
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const dir = path.join(os.homedir(), ".local", "state", "opencode");
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, "agent-model-guard.log"), `${new Date().toISOString()} ${line}\n`, "utf8");
    } catch {
      /* logging is best effort */
    }
  })();
}

/**
 * Launch ledger (2026-09-20) — makes the ORPHAN case observable.
 *
 * The dispatch CALL can be interrupted while the CHILD session keeps running:
 * the anti-loop interrupts the whole session when any call exceeds its limit,
 * and a server restart aborts in-flight calls too. That made "cancelled" look
 * like a failure and caused duplicate dispatches (measured: 3 attempts for one
 * research task whose report had ALREADY been written to disk).
 *
 * Entries (one JSON object per line, `~/.local/state/opencode/launches.jsonl`):
 *   {"kind":"launch_evaluated", ...}  a launch was seen (works even when the
 *                                     engine has no limits: local=false)
 *   {"kind":"refused", ...}           the guard refused it: no child was created
 *   {"kind":"returned","status":...}  the CALL came back — "error"/"cancelled"
 *                                     means the call died, NOT the child
 *   {"kind":"stale", ...}             the call never returned (swept as hung)
 *
 * Protocol (AGENTS.md): after a launch returns error/cancelled, DO NOT
 * re-dispatch — read this ledger and look for the artifact first.
 */
function ledger(entry: Record<string, unknown>): void {
  void (async () => {
    try {
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const dir = path.join(os.homedir(), ".local", "state", "opencode");
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        path.join(dir, "launches.jsonl"),
        `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`,
        "utf8",
      );
    } catch {
      /* logging is best effort */
    }
  })();
}

export default {
  id: "opencode-agent-model-guard",

  async setup(ctx: PluginContext): Promise<() => void> {
    const global = await globalSection();
    const options = resolveOptions({ ...global.section, ...(ctx.options ?? {}) });
    const state = stateFor();
    if (!options.enabled) {
      log("guard disabled by options");
      return () => {};
    }

    // ── config facts: the agents' declared model + mode (deterministic source) ──
    const candidateConfigPaths = async (): Promise<string[]> => {
      if (options.configPaths.length > 0) return options.configPaths;
      const out: string[] = [];
      try {
        const os = await import("node:os");
        const path = await import("node:path");
        const home = os.homedir();
        out.push(path.join(home, ".config", "opencode", "opencode.json"));
        out.push(path.join(home, ".config", "opencode", "opencode.jsonc"));
      } catch {
        /* ignore */
      }
      const fromEnv = process.env.OPENCODE_CONFIG;
      if (typeof fromEnv === "string" && fromEnv.length > 0) out.push(fromEnv);
      try {
        const dir = process.env.OPENCODE_CONFIG_DIR;
        if (typeof dir === "string" && dir.length > 0) {
          const path = await import("node:path");
          out.push(path.join(dir, "opencode.json"));
        }
      } catch {
        /* ignore */
      }
      return out;
    };

    const loadAgents = async (force = false): Promise<void> => {
      if (!force && state.agents.size > 0 && Date.now() - state.agentsLoadedAt < 60_000) return;
      try {
        const fs = await import("node:fs");
        const os = await import("node:os");
        const path = await import("node:path");
        const home = os.homedir();
        const candidates = await candidateConfigPaths();
        log(`config probe: home=${home} candidates=[${candidates.join(" | ")}]`);
        for (const candidate of candidates) {
          try {
            const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as Record<string, unknown>;
            const agents = asRecord(parsed.agents);
            if (agents === undefined) {
              log(`config probe: ${candidate} has no agents block (keys=${Object.keys(parsed).slice(0, 12).join(",")})`);
              continue;
            }
            for (const [name, raw] of Object.entries(agents)) {
              const entry = asRecord(raw);
              if (entry === undefined) continue;
              state.agents.set(name, {
                provider: providerOf(entry.model),
                mode: asString(entry.mode),
              });
            }
            state.agentsLoadedAt = Date.now();
            log(`config loaded: ${state.agents.size} agents from ${candidate}`);
            return;
          } catch (error) {
            log(`config probe failed on ${candidate}: ${String((error as Error)?.message ?? error)}`);
          }
        }
        log("config not readable — locality falls back to the private APIs");
      } catch (error) {
        log(`config probe crashed: ${String((error as Error)?.message ?? error)}`);
      }
    };
    await loadAgents(true);

    const agentFacts = async (agentID: string | undefined): Promise<AgentFacts | undefined> => {
      if (agentID === undefined) return undefined;
      const fromConfig = state.agents.get(agentID);
      if (fromConfig !== undefined) return fromConfig;
      if (ctx.agent?.get === undefined) return undefined;
      try {
        const info = unwrap(await ctx.agent.get({ agentID }), ["agent", "info"]);
        if (info === undefined) return undefined;
        return { provider: providerOf(info.model), mode: asString(info.mode) };
      } catch {
        return undefined;
      }
    };

    /** Where the child will run: the target's declared model, else the launching session's current one. */
    const childEngineOf = async (target: string | undefined, sessionID: string): Promise<string | undefined> => {
      const declared = (await agentFacts(target))?.provider;
      if (declared !== undefined) return declared;
      const row = await sessionRow(sessionID, ctx);
      return row === undefined ? undefined : engineOfRow(row);
    };

    const parentOf = async (sessionID: string): Promise<string | undefined> => {
      const known = state.parents.get(sessionID);
      if (known !== undefined) return known;
      const parent = asString((await sessionRow(sessionID, ctx))?.parentID);
      if (parent !== undefined) state.parents.set(sessionID, parent);
      return parent;
    };

    const registrations: Registration[] = [];

    if (ctx.tool?.hook !== undefined) {
      registrations.push(
        await ctx.tool.hook("execute.before", async (event) => {
          try {
            if (!matches(event.tool, options.launchTools)) return;
            const callID = event.id;
            if (callID === undefined) return;
            const target = targetFromInput(event.input);
            if (target !== undefined) state.targets.set(callID, target);
            log(`tool hook: launch ${callID} tool=${event.tool} target=${target ?? "?"}`);
          } catch (error) {
            log(`execute.before failed: ${String((error as Error)?.message ?? error)}`);
          }
        }),
      );

      registrations.push(
        await ctx.tool.hook("execute.after", (event) => {
          try {
            const callID = event.id;
            if (callID === undefined) return;
            const wasLaunch = options.launchTools.includes(event.tool);
            // Clean up inflight record regardless of status — cancelled/error also mean the call ended
            if (state.inflight.delete(callID)) log(`launch finished (call=${callID})`);
            if (wasLaunch) {
              // The CALL returned. status "error" or "cancelled" means the CALL died (session
              // interrupt, server restart, anti-loop) — the CHILD session may still be
              // working, so this line is what prevents a duplicate dispatch.
              ledger({
                kind: "returned",
                call: callID,
                tool: event.tool,
                status: event.status ?? "unknown",
                agent: event.agent,
                session: event.sessionID,
              });
            }
            state.targets.delete(callID);
          } catch {
            /* ignore */
          }
        }),
      );
    }

    if (ctx.permission?.hook !== undefined) {
      registrations.push(
        await ctx.permission.hook("evaluate", async (event) => {
          try {
            const action = event.action ?? "";
            if (!state.actionsSeen.has(action)) {
              state.actionsSeen.add(action);
              log(`permission action observed: "${action}" (session=${event.sessionID} agent=${event.agent ?? "?"})`);
            }
            if (!matches(action, options.launchActions)) return;

            const callID = event.source?.id ?? `perm:${event.sessionID}:${action}`;
            const messageID = event.source?.messageID;
            const target = state.targets.get(callID) ?? asString(event.resources?.[0]);
            if (!state.launchDumped) {
              state.launchDumped = true;
              log(
                `LAUNCH PERMISSION DUMP ${JSON.stringify({
                  action,
                  resources: event.resources,
                  metadata: event.metadata,
                  source: event.source,
                  agent: event.agent,
                  sessionID: event.sessionID,
                })}`,
              );
            }

            const engine = await childEngineOf(target, event.sessionID);
            const limits = limitsFor(options.engines, engine);
            log(
              `launch evaluate: callID=${callID} msg=${messageID ?? "?"} target=${target ?? "unknown"} ` +
                `caller=${event.agent ?? "?"} engine=${engine ?? "?"} limited=${limits !== undefined}`,
            );
            ledger({
              kind: "launch_evaluated",
              call: callID,
              target: target ?? "unknown",
              caller: event.sessionID,
              caller_agent: event.agent,
              local: limits !== undefined,
            });
            if (engine === undefined || limits === undefined) return;

            await exclusive(state.locks, event.sessionID, async () => {
              const depth = await depthOf(event.sessionID, parentOf);
              const children = await childrenOf(event.sessionID);
              let running = 0;
              if (children === undefined) {
                log(`service unreachable — children not counted, launch allowed (call=${callID} engine=${engine})`);
              } else {
                const open = openReservations(state.reservations.get(event.sessionID) ?? [], children, Date.now());
                state.reservations.set(event.sessionID, open);
                const reserved = open.filter((r) => r.engine.toLowerCase() === engine.toLowerCase()).length;
                running = aliveOn(children, engine).length + reserved;
              }

              const refusal = judge({ depth, running, limits });
              if (refusal !== undefined) {
                event.effect = "deny";
                event.message = refusal === "depth" ? bannerDepth(engine, limits) : bannerChildren(engine, limits, running);
                log(
                  `DENIED ${refusal} (call=${callID} target=${target ?? "?"} session=${event.sessionID} engine=${engine} ` +
                    `depth=${depth} maxDepth=${limits.maxDepth} running=${running} maxChildren=${limits.maxChildren})`,
                );
                ledger({ kind: "refused", call: callID, target: target ?? "unknown", caller: event.sessionID, engine, reason: refusal });
                return;
              }

              const reservations = state.reservations.get(event.sessionID) ?? [];
              reservations.push({ engine, at: Date.now() });
              state.reservations.set(event.sessionID, reservations);
              state.inflight.set(callID, {
                callID,
                sessionID: event.sessionID,
                messageID,
                target: target ?? event.agent ?? "",
                startedAt: Date.now(),
              });
              log(
                `launch reserved (call=${callID} target=${target ?? "?"} session=${event.sessionID} engine=${engine} ` +
                  `depth=${depth} running=${running})`,
              );
            });
          } catch (error) {
            log(`permission evaluate failed: ${String((error as Error)?.message ?? error)}`);
          }
        }),
      );
    }

    // Sweep interval: 10 seconds (was 30s) to clean up stale records faster
    const sweep = setInterval(() => {
      for (const record of state.inflight.values()) {
        if (stale(record, options)) {
          state.inflight.delete(record.callID);
          ledger({ kind: "stale", call: record.callID, target: record.target, session: record.sessionID });
          log(`stale launch record dropped (call=${record.callID})`);
        }
      }
    }, 10_000);
    if (typeof sweep === "object" && sweep !== null && "unref" in sweep) {
      (sweep as { unref?: () => void }).unref?.();
    }

    log(
      `guard ready (config=${global.file}#${CONFIG_SECTION} launchActions=${options.launchActions.join("|")} engines=${JSON.stringify(options.engines)} ` +
        `agents=${state.agents.size} maxLaunchMinutes=${options.maxLaunchMinutes})`,
    );

    return () => {
      clearInterval(sweep);
      for (const registration of registrations) {
        try {
          void registration.dispose();
        } catch {
          /* ignore */
        }
      }
    };
  },
};