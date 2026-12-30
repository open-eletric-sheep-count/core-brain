// crontab — schedule prompts into OpenCode sessions.
//
// Why it is a separate plugin (USER, 2026-11-18): the mechanism must be testable on its own, without
// dreams, memory or any other feature attached. A schedule is a prompt plus an interval; the plugin
// creates a session through the OpenCode API and sends that prompt. Nothing else.
//
// v2 (same day) adds three things the USER asked for:
//   - session names are standardised: `session-YYYYMMDD-HHMM` (configurable template);
//   - `{idleHours}` and `{timestamp}` are substituted in the prompt at fire time;
//   - idle is measured from the USER's own sessions — the scheduler's sessions are excluded, so a
//     dream session does not reset the clock it was triggered by.
//
// What it never does: write memory, touch the store, or run anything while disabled. The default is
// OFF — enabling is an explicit edit of `config.json`.
//
// v3 (2026-11-25, USER): the sessions it creates no longer pile up.
//   - `minIdleHours` on a schedule: a pass that would only answer "too early" creates NO session;
//   - `sessionRetentionDays` at the top: the scheduler's own sessions older than the window are
//     deleted through `DELETE /api/session/{id}` (measured: 204, and the session is gone). Off by
//     default — the transcript is the record of what a pass judged.
//
// v4 (2026-11-28, USER): a session the scheduler created does not survive its own pass.
//   - as soon as it finishes (last turn ended, nothing running after it), its outcome is written to
//     `sessions.log` — errors included — and the session is deleted, whether the pass worked or not;
//   - always on, in the plugin: this is the community default, not an install-specific switch. The
//     transcript was never the record; the log is. Retention stays as the backstop for a session
//     that never finishes.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { matchedBetween, parseCron } from "./cron.mts";
import { listenerOwner } from "./listener-owner.mts";

/** The plugin's own folder: the default place a `script` schedule runs in. */
const PLUGIN_DIR = path.dirname(new URL(import.meta.url).pathname);

export interface Schedule {
  /** Stable id: it is the state key, so renaming it schedules a new run. */
  id: string;
  /**
   * What one run does.
   *
   * - `prompt` (the default, for every existing entry): creates a session and sends `prompt` into it.
   * - `script`: runs `command` on this machine, with no session at all.
   *
   * The split exists because the two jobs are not the same thing (USER, 2026-12-12, the Unix rule):
   * a periodic rescan of a folder is a script and has no business opening an agent session.
   */
  type?: "prompt" | "script";
  /** How often it fires, in seconds (positive, finite). `everyMinutes` still works: ×60. */
  everySeconds?: number;
  /** Legacy interval in minutes; converted to seconds when `everySeconds` is absent. */
  everyMinutes?: number;
  /** A 5-field cron in local time, as in Claude Code's CronCreate; used instead of an interval. */
  cron?: string;
  /** As in CronCreate: false = it fires once and is then removed from the config. Default true. */
  recurring?: boolean;
  /** Who runs a prompt: an OpenCode session or `claude -p` on this machine. Absent: `defaultClientOf()`. */
  client?: "opencode" | "claude";
  /** The text handed to the new session; `{idleHours}` and `{timestamp}` are substituted. */
  prompt?: string;
  /** For `type: "script"`: the command line to run, through the shell, in `cwd`. */
  command?: string;
  /**
   * For `type: "script"`: directory the command runs in. Absent = the plugin's own folder; relative =
   * relative to that folder (`../skill-gateway` is the sibling plugin, wherever OpenCode is
   * installed); `~/…` = the home of whoever runs OpenCode. See `resolveCwd`.
   */
  cwd?: string;
  /** For `type: "script"`: killed after this many seconds. Default 60. */
  timeoutSeconds?: number;
  /** For `client: "claude"`: names of service variables handed to `claude -p` on top of `claudeEnvironment`'s basics. */
  env?: string[];
  /** Off unless true — a schedule without this flag never runs. */
  enabled?: boolean;
  /** Session title; the default template is `session-{timestamp}`. */
  title?: string;
  /**
   * Agent the session is created with. Without it the session record carries no `agent`, and any
   * plugin that resolves the caller by the session record (core-brain does) cannot identify it —
   * measured 2026-11-27: the dream was refused with "could not resolve the running agent".
   */
  agent?: string;
  /**
   * Do not fire before the machine has rested this many hours. Absent/0 = no gate.
   * A gated pass still records the attempt, so it is re-evaluated on the next interval — not on
   * every tick — and no session is created for a pass that would only say "too early".
   */
  minIdleHours?: number;
  /**
   * A command asked right before a prompt is sent: exit code 1 means "not now", and no session is
   * created. Any other answer, a broken command included, lets the prompt go. Runs in `cwd`.
   */
  onlyIf?: string;
}

export interface CrontabConfig {
  /** Master switch. Absent/false = the timer runs but fires nothing. */
  enabled?: boolean;
  /** How often the due check runs. Default 30 s. */
  tickSeconds?: number;
  /** Title prefixes that mark a session as the scheduler's own (excluded from idle). */
  schedulerPrefixes?: string[];
  /**
   * Delete the scheduler's own sessions once they are older than this many days.
   * Absent/0 = never delete. The transcript is the only record of what a pass did, so the default
   * keeps everything; retention is an explicit choice of the install (USER, 2026-11-25).
   */
  sessionRetentionDays?: number;
  schedules?: Schedule[];
}

const CONFIG_FILE = "config.json";
const STATE_DIR = path.join(os.homedir(), ".local", "state", "opencode", "crontab");
const STATE_FILE = path.join(STATE_DIR, "state.json");
/** The last run of each schedule, by id (ISO time). */
export function readState(): Record<string, string> {
  return (readJson(STATE_FILE) as Record<string, string> | null) ?? {};
}
/** One line per finished pass — the record that survives the session being deleted. */
const SESSIONS_LOG = path.join(STATE_DIR, "sessions.log");
/**
 * How long a session must stay idle before it is removed. It is NOT a limit on the pass: while the
 * agent works, `time.busy` keeps moving past `time.idle`, so a session running for 5 minutes or 5
 * hours is never a candidate. The window only starts counting after the last turn ended — 30 min of
 * margin so a pass that pauses between turns (a background synthesis, a slow tool) is never cut.
 */
const FINISHED_GRACE_MS = 30 * 60_000;
const SERVICE_FILE = process.env.OPENCODE_SERVICE_FILE
  ?? path.join(os.homedir(), ".local", "state", "opencode", "service.json");
const LOG = "[crontab]";
/** Stamped on every tick by the core-brain service while it keeps the clock. */
const CLOCK_FILE = path.join(STATE_DIR, "clock.json");
/** How long after its last stamp the service is taken for gone, and OpenCode keeps the clock again. */
const CLOCK_STALE_MS = 120_000;
const TIMER_KEY = Symbol.for("opencode.crontab.timer");
/** Titles this scheduler produced — every prefix it has ever written. */
const DEFAULT_PREFIXES = ["session-", "crontab:"];

/** `YYYYMMDD-HHMM` in local time — the standard name the USER asked for. */
export function formatTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** The session title for one firing: the template with `{timestamp}` filled in. */
export function titleFor(schedule: Schedule, date: Date): string {
  const template = schedule.title && schedule.title.trim() !== "" ? schedule.title : "session-{timestamp}";
  return template.replaceAll("{timestamp}", formatTimestamp(date));
}

/** True when the title marks a session the scheduler itself created. */
export function isSchedulerSession(title: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => title.startsWith(prefix));
}

/**
 * Hours since the USER's last activity, ignoring the scheduler's own sessions.
 *
 * `sessions` is the raw OpenCode list: each row needs `title` and `time.updated` (ms). An empty list
 * means "no activity seen" and reports 0 — never a fabricated idle.
 */
export function idleHours(
  sessions: Array<{ title?: string; time?: { updated?: number } }>,
  now: number,
  prefixes: string[],
): number {
  let latest = 0;
  for (const session of sessions) {
    const title = String(session.title ?? "");
    if (isSchedulerSession(title, prefixes)) continue;
    const updated = Number(session.time?.updated ?? 0);
    if (Number.isFinite(updated) && updated > latest) latest = updated;
  }
  if (latest === 0) return 0;
  return Math.max(0, (now - latest) / 3_600_000);
}

/**
 * The last time a Claude Code session was written to (ms), 0 when there is none. The USER may work
 * there for hours without touching OpenCode, and that is not rest.
 */
export function claudeActivity(configDir: string): number {
  let latest = 0;
  const projects = path.join(configDir, "projects");
  try {
    for (const project of fs.readdirSync(projects)) {
      const folder = path.join(projects, project);
      if (!fs.statSync(folder).isDirectory()) continue;
      for (const file of fs.readdirSync(folder)) {
        if (file.endsWith(".jsonl")) latest = Math.max(latest, fs.statSync(path.join(folder, file)).mtimeMs);
      }
    }
  } catch {
    // no Claude Code on this machine, or a file that went away while it was read
  }
  return latest;
}

/** Whether the service stamped the clock a moment ago: then OpenCode's own timer does nothing. */
export function serviceKeepsClock(stamp: unknown, now: number): boolean {
  const at = Number((stamp as { at?: number } | null)?.at ?? 0);
  return now - at < CLOCK_STALE_MS;
}

/**
 * The scheduler's own sessions that are older than the retention window.
 *
 * Pure on purpose: retention decides what disappears from the USER's list, so the rule is tested
 * without an API call. Only sessions the scheduler named itself are candidates — a session of the
 * USER is never touched, however old it is.
 */
export function staleSessions(
  sessions: Array<{ id?: string; title?: string; time?: { updated?: number } }>,
  prefixes: string[],
  retentionDays: number,
  now: number,
): string[] {
  if (!(retentionDays > 0)) return [];
  const cutoff = now - retentionDays * 86_400_000;
  const stale: string[] = [];
  for (const session of sessions) {
    const id = String(session.id ?? "");
    if (id === "") continue;
    if (!isSchedulerSession(String(session.title ?? ""), prefixes)) continue;
    const updated = Number(session.time?.updated ?? 0);
    if (!Number.isFinite(updated) || updated <= 0) continue;
    if (updated < cutoff) stale.push(id);
  }
  return stale;
}

/** Substitutes the placeholders the prompt may carry. */
export function fillPrompt(prompt: string, values: { idleHours: number; timestamp: string }): string {
  return prompt
    .replaceAll("{idleHours}", (Math.floor(values.idleHours * 10) / 10).toFixed(1))
    .replaceAll("{timestamp}", values.timestamp);
}

/** One row of the session list — only the fields this plugin decides on. */
export interface SessionRow {
  id?: string;
  title?: string;
  outcome?: string;
  time?: { created?: number; updated?: number; busy?: number; idle?: number };
}

/**
 * A session is finished when its last turn ended and nothing has run since.
 *
 * `time.idle` marks the end of a turn and `time.busy` moves forward while the agent works, so a busy
 * stamp NEWER than the idle one means the pass is still going (measured 2026-11-28 on a live
 * session: idle 17:09:44, busy 17:09:58). The grace window keeps a session alive across the short
 * gap between two turns of the same pass.
 */
export function isFinished(session: SessionRow, now: number, graceMs: number): boolean {
  const idle = Number(session.time?.idle ?? 0);
  if (!Number.isFinite(idle) || idle <= 0) return false;
  const busy = Number(session.time?.busy ?? 0);
  if (Number.isFinite(busy) && busy > idle) return false;
  return now - idle >= graceMs;
}

/**
 * The scheduler's own sessions that have finished. Pure on purpose: this decides what disappears,
 * so it is tested without an API call. A session the USER created is never a candidate.
 */
export function finishedSessions(
  sessions: SessionRow[],
  prefixes: string[],
  now: number,
  graceMs: number,
): SessionRow[] {
  return sessions.filter((session) => {
    if (!isSchedulerSession(String(session.title ?? ""), prefixes)) return false;
    return isFinished(session, now, graceMs);
  });
}

/** What a pass left behind: the errors it hit and the last thing it said. */
export interface SessionDigest {
  errors: string[];
  lastText: string;
}

/**
 * The failure an assistant message carries when it never reached a tool (`/openapi.json`,
 * `Session.Message.Assistant.error`, `Session.StructuredError`).
 */
interface MessageFailure {
  type?: string;
  message?: string;
  status?: number;
}

/**
 * Reads the failure a pass hit before it could call a tool (2026-12-12): when the provider is down
 * the error lands on the message, not on a tool, and `sessions.log` is the only copy — the
 * transcript is deleted right after. A tool-only digest recorded `errors=0` for a pass that died
 * with `ECONNREFUSED`.
 */
function messageFailure(error: MessageFailure | undefined): string {
  const message = error?.message?.trim() ?? "";
  if (message === "") return "";
  const kind = error?.type?.trim() || "Error";
  const status = typeof error?.status === "number" ? ` ${error.status}` : "";
  return `ERROR ${kind}${status}: ${message}`;
}

/** One line of `sessions.log`: when, which session, how long, how it ended, and what went wrong. */
export function passLine(session: SessionRow, digest: SessionDigest, deleted: boolean, now: number): string {
  const created = Number(session.time?.created ?? 0);
  const idle = Number(session.time?.idle ?? now);
  const seconds = created > 0 && idle > created ? Math.round((idle - created) / 1000) : 0;
  const duration = `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  const detail = digest.errors[0] ?? digest.lastText;
  const clean = detail.replaceAll(/\s+/g, " ").trim().slice(0, 240);
  return [
    new Date(idle > 0 ? idle : now).toISOString(),
    String(session.title ?? "?"),
    String(session.id ?? "?"),
    duration,
    `outcome=${String(session.outcome ?? "unknown")}`,
    `errors=${digest.errors.length}`,
    `deleted=${deleted ? "yes" : "no"}`,
    clean === "" ? "-" : clean,
  ].join(" | ");
}

/** A schedule is usable when every field the run depends on is present and sane. */
function validSchedule(value: unknown): value is Schedule {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  const idOk = typeof row.id === "string" && row.id.trim() !== "";
  const kind = row.type === "script" ? "script" : "prompt";
  const intervalOk =
    (typeof row.everySeconds === "number" && Number.isFinite(row.everySeconds) && row.everySeconds > 0) ||
    (typeof row.everyMinutes === "number" && Number.isFinite(row.everyMinutes) && row.everyMinutes > 0);
  if (!idOk || !(intervalOk || parseCron(row.cron) !== null)) return false;
  // Each kind answers for its own payload: a prompt must carry text, a script must carry a command.
  return kind === "script"
    ? typeof row.command === "string" && row.command.trim() !== ""
    : typeof row.prompt === "string" && row.prompt.trim() !== "";
}

/** The interval of a schedule in seconds: `everySeconds` wins, legacy minutes are converted. */
/**
 * The directory a `script` schedule runs in.
 *
 * `spawn` takes `cwd` literally: `~` is expanded by a shell, never by Node, so a `cwd` written as
 * `~/.config/…` made the job fail to start (found 2026-12-13, on the disabled `skills-index` job). A
 * relative `cwd` is resolved against the plugin's own folder, so a shared config never needs to name
 * anyone's home.
 */
export function resolveCwd(cwd: string | undefined, pluginDir: string, home: string): string {
  if (cwd === undefined || cwd.trim() === "") return pluginDir;
  const value = cwd.trim();
  if (value === "~") return home;
  if (value.startsWith("~/")) return path.join(home, value.slice(2));
  return path.resolve(pluginDir, value);
}

export function intervalSeconds(schedule: Schedule): number {
  if (typeof schedule.everySeconds === "number" && Number.isFinite(schedule.everySeconds) && schedule.everySeconds > 0) {
    return schedule.everySeconds;
  }
  return (schedule.everyMinutes ?? 0) * 60;
}

/** Reads the config document; invalid rows are reported and dropped, never guessed. */
export function parseConfig(raw: unknown): CrontabConfig {
  if (!raw || typeof raw !== "object") return { enabled: false, schedules: [] };
  const doc = raw as Record<string, unknown>;
  const schedules: Schedule[] = [];
  if (Array.isArray(doc.schedules)) {
    for (const row of doc.schedules) {
      if (validSchedule(row)) {
        const kind = row.type === "script" ? "script" : "prompt";
        schedules.push({
          id: row.id.trim(),
          type: kind,
          everySeconds: intervalSeconds(row as Schedule),
          cron: typeof row.cron === "string" && parseCron(row.cron) ? row.cron.trim() : undefined,
          recurring: row.recurring !== false,
          client: row.client === "claude" || row.client === "opencode" ? row.client : undefined,
          prompt: typeof row.prompt === "string" ? row.prompt : undefined,
          command: typeof row.command === "string" ? row.command.trim() : undefined,
          cwd: typeof row.cwd === "string" && row.cwd.trim() !== "" ? row.cwd.trim() : undefined,
          timeoutSeconds:
            typeof row.timeoutSeconds === "number" && Number.isFinite(row.timeoutSeconds) && row.timeoutSeconds > 0
              ? row.timeoutSeconds
              : undefined,
          enabled: row.enabled === true,
          title: typeof row.title === "string" ? row.title : undefined,
          agent: typeof row.agent === "string" && row.agent.trim() !== "" ? row.agent.trim() : undefined,
          minIdleHours: typeof row.minIdleHours === "number" && Number.isFinite(row.minIdleHours) && row.minIdleHours > 0
            ? row.minIdleHours
            : undefined,
          onlyIf: typeof row.onlyIf === "string" && row.onlyIf.trim() !== "" ? row.onlyIf.trim() : undefined,
          env: envNames(row.env),
        });
      } else {
        console.warn(`${LOG} ignoring an invalid schedule row`);
      }
    }
  }
  // A very small tick is a busy loop; anything below the floor becomes the floor, not the default.
  const tick = typeof doc.tickSeconds === "number" && Number.isFinite(doc.tickSeconds)
    ? Math.max(5, doc.tickSeconds)
    : 30;
  const prefixes = Array.isArray(doc.schedulerPrefixes)
    ? doc.schedulerPrefixes.filter((value): value is string => typeof value === "string" && value !== "")
    : DEFAULT_PREFIXES;
  const retention = typeof doc.sessionRetentionDays === "number" && Number.isFinite(doc.sessionRetentionDays)
    ? Math.max(0, doc.sessionRetentionDays)
    : 0;
  return { enabled: doc.enabled === true, tickSeconds: tick, schedulerPrefixes: prefixes, sessionRetentionDays: retention, schedules };
}

/**
 * The schedules that are due at `now`. Pure on purpose: this is the rule the whole feature hangs
 * on, so it is tested without a timer, a session or a file.
 */
export function dueSchedules(
  config: CrontabConfig,
  state: Record<string, string>,
  now: number,
): Schedule[] {
  if (!config.enabled) return [];
  return (config.schedules ?? []).filter((schedule) => {
    if (schedule.enabled !== true) return false;
    const last = Date.parse(state[schedule.id] ?? "");
    const cron = parseCron(schedule.cron);
    if (cron) return !Number.isNaN(last) && matchedBetween(cron, last, now);
    if (Number.isNaN(last)) return true;
    return now - last >= intervalSeconds(schedule) * 1000;
  });
}

/**
 * A cron schedule seen for the first time starts counting now: it waits for its next matching minute,
 * as in CronCreate, instead of firing at once. Returns whether `state` changed.
 */
export function seedCronSchedules(config: CrontabConfig, state: Record<string, string>, now: number): boolean {
  let changed = false;
  for (const schedule of config.schedules ?? []) {
    if (schedule.cron && state[schedule.id] === undefined) {
      state[schedule.id] = new Date(now).toISOString();
      changed = true;
    }
  }
  return changed;
}

/**
 * The config file in force: `CRONTAB_CONFIG`, else the `crontab.configFile` of the core-brain config
 * (an install points it at its own file, which then replaces the plugin's), else the plugin's own.
 */
export function configPathOf(pluginDir: string = PLUGIN_DIR): string {
  if (process.env.CRONTAB_CONFIG) return process.env.CRONTAB_CONFIG;
  const configured = (coreBrainConfig() as { crontab?: { configFile?: unknown } } | null)?.crontab?.configFile;
  if (typeof configured === "string" && configured.trim() !== "") return resolveCwd(configured, pluginDir, os.homedir());
  return path.join(pluginDir, CONFIG_FILE);
}

/** The core-brain config of this machine (`~/.config/core-brain/config.json`), or null. */
function coreBrainConfig(): unknown {
  const home = process.env.CORE_BRAIN_HOME || path.join(os.homedir(), ".config", "core-brain");
  return readJson(path.join(home, "config.json"));
}

/** The client of a schedule that names none: the core-brain config's `defaultClient`, else OpenCode. */
export function defaultClientOf(): "opencode" | "claude" {
  return (coreBrainConfig() as { defaultClient?: unknown } | null)?.defaultClient === "claude" ? "claude" : "opencode";
}

/** A one-shot schedule (`recurring: false`) leaves the config once it has fired. */
function removeOneShot(schedule: Schedule): void {
  if (schedule.recurring !== false) return;
  const file = configPathOf();
  const doc = readJson(file) as { schedules?: Array<{ id?: string }> } | null;
  if (!doc || !Array.isArray(doc.schedules)) return;
  doc.schedules = doc.schedules.filter((row) => row?.id !== schedule.id);
  writeJson(file, doc);
  console.log(`${LOG} ${schedule.id}: one-shot, removed from ${file}`);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temporary, file);
}

/** "stopped" when nobody listens at the address: the password is not sent, and the reason is told right. */
function serviceCredentials(): { url: string; auth: string } | "stopped" | null {
  const service = readJson(SERVICE_FILE) as { url?: string; password?: string } | null;
  if (!service?.url || !service.password) return null;
  const owner = listenerOwner(service.url);
  if (owner === "none") return "stopped";
  if (owner === "other") {
    console.warn(`${LOG} ${service.url} is not an OpenCode of this user: its password is not sent`);
    return null;
  }
  const token = Buffer.from(`opencode:${service.password}`).toString("base64");
  return { url: service.url, auth: `Basic ${token}` };
}

/** The session list, or null when OpenCode is not running (its address stays in the file). */
async function listSessions(url: string, auth: string): Promise<Array<{ id?: string; title?: string; time?: { updated?: number } }> | null> {
  let response: Response;
  try {
    response = await fetch(`${url}/api/session?limit=2000`, { headers: { Authorization: auth } });
  } catch {
    return null;
  }
  if (!response.ok) return [];
  const payload = (await response.json()) as { data?: unknown } | unknown[];
  const rows = Array.isArray(payload) ? payload : (payload as { data?: unknown }).data;
  return Array.isArray(rows) ? (rows as Array<{ id?: string; title?: string; time?: { updated?: number } }>) : [];
}

async function createSession(url: string, auth: string, title: string, agent?: string): Promise<string | null> {
  const response = await fetch(`${url}/api/session`, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify(agent ? { title, agent } : { title }),
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as { data?: { id?: string } };
  return payload?.data?.id ?? null;
}

async function sendPrompt(url: string, auth: string, sessionID: string, text: string): Promise<boolean> {
  const response = await fetch(`${url}/api/session/${sessionID}/prompt`, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  return response.ok;
}

/**
 * Removes a session and everything attached to it.
 *
 * The route is `DELETE /api/session/{id}` — measured 2026-11-25 against the running service: 204 and
 * a following GET returns 404. The legacy `/session/{id}` answers 405 and is never used. A 404 here
 * counts as success: the session is gone, which is the whole point.
 */
async function deleteSession(url: string, auth: string, sessionID: string): Promise<boolean> {
  const response = await fetch(`${url}/api/session/${sessionID}`, { method: "DELETE", headers: { Authorization: auth } });
  return response.ok || response.status === 404;
}

/** Appends one line to `sessions.log`. A log that cannot be written is reported, never swallowed. */
function appendLog(line: string): void {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(SESSIONS_LOG, `${line}\n`, "utf8");
  } catch (error) {
    console.warn(`${LOG} sessions.log could not be written: ${String(error)}`);
  }
}

/** One message row as the API returns it, narrowed to what the digest reads. */
export interface DigestRow {
  type?: string;
  content?: Array<Record<string, unknown>>;
  error?: MessageFailure;
}

/**
 * Keeps only what a reader needs later: the errors the pass hit and the last thing it said.
 *
 * A provider that is down leaves its failure on the message, not on a tool, so both are read —
 * measured 2026-11-09: a pass that died with `ECONNREFUSED` was logged as `errors=0`.
 */
export function digestFromMessages(rows: DigestRow[]): SessionDigest {
  const errors: string[] = [];
  let lastText = "";
  for (const row of rows) {
    if (row.type !== "assistant") continue;
    const failure = messageFailure(row.error);
    if (failure !== "" && !errors.includes(failure)) errors.push(failure);
    for (const part of row.content ?? []) {
      if (part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") {
        lastText = part.text.trim();
        continue;
      }
      if (part.type !== "tool") continue;
      const state = part.state as { status?: string; content?: Array<{ text?: string }> } | undefined;
      const text = (state?.content ?? []).map((item) => item.text ?? "").join(" ").trim();
      if (text === "") continue;
      const failed = state?.status === "error" || /^ERROR\b/i.test(text) || /\bERROR:/.test(text);
      if (failed && !errors.includes(text)) errors.push(text);
    }
  }
  // A plain `ERROR ...` sentence reads better in the log than a JSON blob that merely contains one,
  // so those go first; the rest is kept as evidence when there is nothing else.
  const direct = errors.filter((text) => /^ERROR\b/i.test(text));
  const rest = errors.filter((text) => !/^ERROR\b/i.test(text));
  return { errors: [...direct, ...rest].slice(0, 3), lastText };
}

/**
 * Reads the tail of a session and keeps only what a reader needs later: the errors it hit and the
 * last thing it said. The transcript is deleted right after, so this is the only copy.
 */
async function sessionDigest(url: string, auth: string, sessionID: string): Promise<SessionDigest> {
  const response = await fetch(`${url}/api/session/${sessionID}/message?limit=120`, { headers: { Authorization: auth } });
  if (!response.ok) return digestFromMessages([]);
  const payload = (await response.json()) as { data?: unknown };
  const rows = Array.isArray(payload?.data) ? (payload.data as DigestRow[]) : [];
  return digestFromMessages(rows);
}

/**
 * Removes the scheduler's finished sessions, writing what each pass did to `sessions.log` first.
 *
 * The log line is written BEFORE the delete: if the delete fails the line still exists, and if the
 * log cannot be written the session is still deleted — a pass is never kept alive by a failed log.
 */
export async function reapFinished(config: CrontabConfig, now: number): Promise<number> {
  const credentials = serviceCredentials();
  if (!credentials || credentials === "stopped") return 0;
  const prefixes = config.schedulerPrefixes ?? DEFAULT_PREFIXES;
  const sessions = await listSessions(credentials.url, credentials.auth);
  if (sessions === null) return 0;
  const finished = finishedSessions(sessions, prefixes, now, FINISHED_GRACE_MS);
  let removed = 0;
  for (const session of finished) {
    const id = String(session.id ?? "");
    if (id === "") continue;
    const digest = await sessionDigest(credentials.url, credentials.auth, id);
    const deleted = await deleteSession(credentials.url, credentials.auth, id);
    appendLog(passLine(session, digest, deleted, now));
    if (deleted) removed += 1;
  }
  if (finished.length > 0) {
    console.log(`${LOG} reap: ${removed}/${finished.length} finished session(s) removed, logged to sessions.log`);
  }
  return removed;
}

export async function fire(schedule: Schedule, config: CrontabConfig, state: Record<string, string>): Promise<boolean> {
  if (schedule.type === "script") {
    return runScript(schedule, state);
  }
  const now = Date.now();
  /** The attempt counts: it is tried again on the next interval, not on every tick. */
  const skip = (reason: string): false => {
    state[schedule.id] = new Date(now).toISOString();
    writeJson(STATE_FILE, state);
    console.log(`${LOG} ${schedule.id}: skipped — ${reason}, no session created`);
    return false;
  };
  const found = serviceCredentials();
  const credentials = found !== "stopped" ? found : null;
  const forClaude = (schedule.client ?? defaultClientOf()) === "claude";
  if (found === "stopped" && !forClaude) return skip("OpenCode is not running");
  if (!credentials && !forClaude) return skip("OpenCode has no service address");
  const date = new Date(now);
  const timestamp = formatTimestamp(date);
  const prefixes = config.schedulerPrefixes ?? DEFAULT_PREFIXES;
  const sessions = credentials ? await listSessions(credentials.url, credentials.auth) : null;
  if (sessions === null && !forClaude) return skip("OpenCode is not running");
  const claude = claudeActivity(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"));
  const openCodeIdle = sessions ? idleHours(sessions, now, prefixes) : Number.POSITIVE_INFINITY;
  const idle = Math.max(0, Math.min(openCodeIdle, claude > 0 ? (now - claude) / 3_600_000 : openCodeIdle));

  // A gated pass creates NO session: the agent would only answer "too early", and that session would
  // sit in the USER's list for nothing. The attempt is still recorded, so the gate is re-evaluated on
  // the next interval instead of on every tick.
  const minimum = schedule.minIdleHours ?? 0;
  if (minimum > 0 && idle < minimum) return skip(`idle ${idle.toFixed(1)} h < ${minimum} h`);
  if (schedule.onlyIf !== undefined) {
    const cwd = resolveCwd(schedule.cwd, PLUGIN_DIR, os.homedir());
    const asked = spawnSync(schedule.onlyIf, { cwd, shell: true, timeout: 10_000, encoding: "utf8" });
    if (asked.status === 1) return skip(asked.stdout.trim() || "onlyIf said no");
  }

  const text = fillPrompt(schedule.prompt, { idleHours: Number.isFinite(idle) ? idle : 0, timestamp });
  if (forClaude) return runClaude(schedule, text, state);

  const title = titleFor(schedule, date);
  const sessionID = await createSession(credentials!.url, credentials!.auth, title, schedule.agent);
  if (!sessionID) {
    console.warn(`${LOG} ${schedule.id}: the session could not be created`);
    return false;
  }
  const sent = await sendPrompt(credentials!.url, credentials!.auth, sessionID, text);
  if (!sent) {
    console.warn(`${LOG} ${schedule.id}: the prompt did not go through (session ${sessionID})`);
    return false;
  }
  state[schedule.id] = new Date().toISOString();
  writeJson(STATE_FILE, state);
  removeOneShot(schedule);
  console.log(`${LOG} ${schedule.id}: fired into ${title} (${sessionID}), idle ${idle.toFixed(1)} h`);
  return true;
}

/** A Claude Code pass may think for long; a script's 60 s would cut it. */
const CLAUDE_TIMEOUT_SECONDS = 3600;

/**
 * Runs a prompt with `claude -p` on this machine (`client: "claude"`), in `cwd` (default: the home),
 * as `agent` when one is given. Its exit is written to `sessions.log`, like an OpenCode pass.
 */
const BASIC_ENV = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TZ", "TMPDIR", "DISPLAY", "WAYLAND_DISPLAY"]);
const BASIC_ENV_PREFIXES = ["LC_", "XDG_", "ANTHROPIC_", "CLAUDE_"];

function envNames(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const names = raw.filter((name): name is string => typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  return names.length > 0 ? names : undefined;
}

/**
 * The environment `claude -p` runs with: the basics a session needs plus the names the row lists.
 * The service's own variables (database passwords, tokens, the SSH agent) stay out unless listed.
 */
export function claudeEnvironment(source: NodeJS.ProcessEnv, extra: string[] = []): NodeJS.ProcessEnv {
  const wanted = (name: string) =>
    BASIC_ENV.has(name) || BASIC_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)) || extra.includes(name);
  return Object.fromEntries(Object.entries(source).filter(([name]) => wanted(name)));
}

async function runClaude(schedule: Schedule, text: string, state: Record<string, string>): Promise<boolean> {
  if (running.has(schedule.id)) {
    console.log(`${LOG} ${schedule.id}: still running — this run is skipped`);
    return false;
  }
  running.add(schedule.id);
  const startedAt = Date.now();
  const timeout = schedule.timeoutSeconds ?? CLAUDE_TIMEOUT_SECONDS;
  const args = ["-p", ...(schedule.agent ? ["--agent", schedule.agent] : []), "--", text];
  state[schedule.id] = new Date(startedAt).toISOString();
  writeJson(STATE_FILE, state);
  try {
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.env.CRONTAB_CLAUDE_BIN || "claude", args, {
        cwd: resolveCwd(schedule.cwd ?? "~", PLUGIN_DIR, os.homedir()),
        env: claudeEnvironment(process.env, schedule.env),
        stdio: "ignore",
      });
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // a child that cannot be killed is reported by the exit path
        }
        resolve(124);
      }, timeout * 1000);
      child.on("exit", (exit) => {
        clearTimeout(timer);
        resolve(exit);
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve(127);
      });
    });
    const took = ((Date.now() - startedAt) / 1000).toFixed(1);
    appendLog(`${new Date().toISOString()} ${schedule.id} claude exit=${code} took=${took}s`);
    if (code !== 0) {
      console.warn(`${LOG} ${schedule.id}: claude exited ${code} in ${took}s`);
      return false;
    }
    removeOneShot(schedule);
    console.log(`${LOG} ${schedule.id}: claude ok in ${took}s`);
    return true;
  } finally {
    running.delete(schedule.id);
  }
}

/**
 * Runs one `type: "script"` schedule: a command on this machine, no session, no agent.
 *
 * The rule it follows (USER, 2026-12-12, the Unix rule): the crontab keeps time and nothing else, so a
 * periodic rescan of a folder is a command and must not cost a session. The run is bounded by
 * `timeoutSeconds`, its exit code is logged, and the state is written whether it succeeded or not —
 * a command that fails every time must not turn into a busy loop.
 *
 * One run per schedule at a time: a command slower than its interval would otherwise pile up copies of
 * itself. The guard is `running`, held for the duration.
 */
const running = new Set<string>();

async function runScript(schedule: Schedule, state: Record<string, string>): Promise<boolean> {
  if (running.has(schedule.id)) {
    console.log(`${LOG} ${schedule.id}: still running — this run is skipped`);
    return false;
  }
  if (typeof schedule.command !== "string" || schedule.command.trim() === "") {
    console.warn(`${LOG} ${schedule.id}: no command to run`);
    return false;
  }
  running.add(schedule.id);
  const startedAt = Date.now();
  try {
    const result = await new Promise<{ code: number | null; timedOut: boolean }>((resolve) => {
      const child = spawn(schedule.command as string, {
        cwd: resolveCwd(schedule.cwd, PLUGIN_DIR, os.homedir()),
        shell: true,
        env: process.env,
        stdio: "ignore",
      });
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // a child that cannot be killed is reported by the exit path
        }
        resolve({ code: 124, timedOut: true });
      }, (schedule.timeoutSeconds ?? 60) * 1000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve({ code, timedOut: false });
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve({ code: 127, timedOut: false });
      });
    });
    const took = ((Date.now() - startedAt) / 1000).toFixed(1);
    // The interval counts from the start: counted from the end, a 1 s script set to 30 s ran every 60 s
    // (measured 2026-12-30), because the next tick found 29 s and waited one more tick.
    state[schedule.id] = new Date(startedAt).toISOString();
    writeJson(STATE_FILE, state);
    if (result.timedOut) {
      console.warn(`${LOG} ${schedule.id}: script killed after ${took}s (timeout ${schedule.timeoutSeconds ?? 60}s)`);
      return false;
    }
    if (result.code !== 0) {
      console.warn(`${LOG} ${schedule.id}: script exited ${result.code} in ${took}s`);
      return false;
    }
    console.log(`${LOG} ${schedule.id}: script ok in ${took}s`);
    return true;
  } catch (failure) {
    console.warn(`${LOG} ${schedule.id}: script failed to start (${String(failure)})`);
    return false;
  } finally {
    running.delete(schedule.id);
  }
}

/**
 * Deletes the scheduler's own sessions past the retention window.
 *
 * The transcript is the only record of what a pass judged, so retention is opt-in and never touches
 * a session the scheduler did not name itself.
 */
export async function sweep(config: CrontabConfig, now: number): Promise<number> {
  const days = config.sessionRetentionDays ?? 0;
  if (!(days > 0)) return 0;
  const credentials = serviceCredentials();
  if (!credentials || credentials === "stopped") return 0;
  const prefixes = config.schedulerPrefixes ?? DEFAULT_PREFIXES;
  const sessions = await listSessions(credentials.url, credentials.auth);
  if (sessions === null) return 0;
  const stale = staleSessions(sessions, prefixes, days, now);
  let removed = 0;
  for (const sessionID of stale) {
    if (await deleteSession(credentials.url, credentials.auth, sessionID)) removed += 1;
  }
  console.log(`${LOG} retention ${days} d: ${removed} session(s) deleted, ${stale.length - removed} could not be`);
  return removed;
}

/**
 * Fires every due schedule once. Exported so the pass can be executed on demand (a test, a manual
 * run) instead of only by the timer inside `setup`.
 */
export async function dispatch(
  config: CrontabConfig,
  state: Record<string, string>,
  now: number,
): Promise<string[]> {
  const fired: string[] = [];
  seedCronSchedules(config, state, now);
  for (const schedule of dueSchedules(config, state, now)) {
    if (await fire(schedule, config, state)) fired.push(schedule.id);
  }
  return fired;
}

/**
 * Starts the clock. The core-brain service keeps it whenever it runs, so it ticks with every CLI
 * closed; OpenCode's own timer stays quiet meanwhile and takes over when the service is not there.
 */
export function startClock(keeper: "service" | "opencode"): ReturnType<typeof setInterval> {
  const initial = parseConfig(readJson(configPathOf()));
  const inFlight = new Set<string>();

  if (!initial.enabled) {
    console.log(`${LOG} disabled (config.json: "enabled": false)`);
  } else {
    console.log(`${LOG} on — ${(initial.schedules ?? []).length} schedule(s), tick ${initial.tickSeconds}s`);
  }

  const stamp = (): void => writeJson(CLOCK_FILE, { at: Date.now(), pid: process.pid });
  // Stamped before the first tick, so that OpenCode's timer is already quiet when it comes.
  if (keeper === "service") stamp();

  // The config is re-read on every tick: enabling a schedule in the file must work without a
  // host reload (USER, 2026-11-18 — the first version only woke up on restart).
  let lastSweep = 0;
  let lastReap = 0;
  const tick = (): void => {
    if (keeper === "service") stamp();
    else if (serviceKeepsClock(readJson(CLOCK_FILE), Date.now())) return;
    const config = parseConfig(readJson(configPathOf()));
    // Reaping runs even when the scheduler is off: the sessions it created are its leftovers, and
    // the log line is the only record left once they are gone.
    if (Date.now() - lastReap >= 60_000) {
      lastReap = Date.now();
      void reapFinished(config, Date.now()).catch((error) => console.warn(`${LOG} reap: ${String(error)}`));
    }
    if (!config.enabled) return;
    const state = (readJson(STATE_FILE) as Record<string, string> | null) ?? {};
    if (seedCronSchedules(config, state, Date.now())) writeJson(STATE_FILE, state);
    for (const schedule of dueSchedules(config, state, Date.now())) {
      if (inFlight.has(schedule.id)) continue;
      inFlight.add(schedule.id);
      void fire(schedule, config, state)
        .catch((error) => console.warn(`${LOG} ${schedule.id}: ${String(error)}`))
        .finally(() => inFlight.delete(schedule.id));
    }
    // Retention runs at most once an hour: a list call every tick would be noise for nothing.
    if ((config.sessionRetentionDays ?? 0) > 0 && Date.now() - lastSweep >= 3_600_000) {
      lastSweep = Date.now();
      void sweep(config, Date.now()).catch((error) => console.warn(`${LOG} sweep: ${String(error)}`));
    }
  };
  const timer = setInterval(() => {
    try {
      tick();
    } catch (error) {
      console.warn(`${LOG} tick: ${String(error)}`);
    }
  }, (initial.tickSeconds ?? 30) * 1000);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

export default {
  id: "crontab",
  async setup(_ctx: unknown): Promise<void> {
    // A reloaded plugin must replace its own timer: keeping the old one alive means the previous
    // configuration (and the previous code) keeps firing — measured 2026-11-18 at 17:40, when the
    // sessions still carried the v1 title after v2 had been installed.
    const previous = (globalThis as Record<symbol, unknown>)[TIMER_KEY];
    if (previous) clearInterval(previous as ReturnType<typeof setInterval>);
    (globalThis as Record<symbol, unknown>)[TIMER_KEY] = startClock("opencode");
  },
};
