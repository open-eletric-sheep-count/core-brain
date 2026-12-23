#!/usr/bin/env node
// crontab.mts — the crontab plugin's command line: `help` (the manual, with the live config) and
// `status` (the last run of each job). Read-only: it never fires a job, never writes state.
//
// The config is parsed by the plugin's own `parseConfig` (imported from index.ts — it has no plugin
// context at import time), so the jobs printed here are exactly the jobs the timer sees.
// Node strips the types itself (23.6+; the installer requires 24).
//
// Usage: node crontab.mts [help|status] [--config <path>]   (env: CRONTAB_CONFIG)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configPathOf, parseConfig, intervalSeconds, resolveCwd } from "./index.ts";
import type { CrontabConfig, Schedule } from "./index.ts";

/** The config as the plugin reads it, or why there is none. */
interface Loaded {
  file: string;
  missing?: boolean;
  invalid?: string;
  config?: CrontabConfig;
  dropped?: number;
}

const HERE = path.dirname(new URL(import.meta.url).pathname);

function parseArgs(argv: string[]): { command: string; configPath: string } {
  let command: string | undefined;
  let config = process.env.CRONTAB_CONFIG || undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--config") config = argv[++i];
    else if (arg.startsWith("--config=")) config = arg.slice("--config=".length);
    else if (command === undefined) command = arg;
  }
  return { command: command ?? "help", configPath: path.resolve(config ?? configPathOf(HERE)) };
}

function paths(): { stateDir: string; stateFile: string; sessionsLog: string; serviceFile: string } {
  const stateDir = path.join(os.homedir(), ".local", "state", "opencode", "crontab");
  return {
    stateDir,
    stateFile: path.join(stateDir, "state.json"),
    sessionsLog: path.join(stateDir, "sessions.log"),
    serviceFile: process.env.OPENCODE_SERVICE_FILE ?? path.join(os.homedir(), ".local", "state", "opencode", "service.json"),
  };
}

/** The config as the plugin reads it, plus what the plugin silently drops. */
function loadConfig(file: string): Loaded {
  if (!fs.existsSync(file)) return { file, missing: true };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { file, invalid: String((error as Error)?.message ?? error) };
  }
  const warn = console.warn;
  console.warn = () => {}; // parseConfig reports dropped rows on the console; counted below instead
  let config: CrontabConfig;
  try {
    config = parseConfig(raw);
  } finally {
    console.warn = warn;
  }
  const rows = (raw as { schedules?: unknown } | null)?.schedules;
  const rawRows = Array.isArray(rows) ? rows.length : 0;
  return { file, config, dropped: rawRows - (config.schedules ?? []).length };
}

function every(seconds: number): string {
  if (seconds % 3600 === 0) return `every ${seconds} s (${seconds / 3600} h)`;
  if (seconds % 60 === 0) return `every ${seconds} s (${seconds / 60} min)`;
  return `every ${seconds} s`;
}

/** One line per job: name, type, interval, agent or command, enabled. */
export function jobLines(config: CrontabConfig): string[] {
  return (config.schedules ?? []).map((job) => {
    const what = job.type === "script"
      ? `command="${job.command}" cwd=${resolveCwd(job.cwd, HERE, os.homedir())} timeout=${job.timeoutSeconds ?? 60} s`
      : `agent=${job.agent ?? "(app default)"}${job.minIdleHours ? ` minIdleHours=${job.minIdleHours}` : ""} title=${job.title ?? "session-{timestamp}"}`;
    return `  ${job.id.padEnd(16)} ${String(job.type).padEnd(7)} ${every(intervalSeconds(job)).padEnd(26)} ${job.enabled ? "enabled " : "disabled"} ${what}`;
  });
}

function configuredNow(loaded: Loaded): string[] {
  const out: string[] = [];
  out.push(`  config file            ${loaded.file}`);
  if (loaded.missing) {
    out.push("  (no config file — the plugin reads nothing and fires nothing)");
    return out;
  }
  if (loaded.invalid) {
    out.push(`  (the config file is not valid JSON — the plugin treats it as disabled: ${loaded.invalid})`);
    return out;
  }
  const c = loaded.config ?? {};
  const jobs = c.schedules ?? [];
  out.push(`  master switch          ${c.enabled ? "enabled" : "disabled (no job fires, whatever its own flag)"}`);
  out.push(`  tick                   every ${c.tickSeconds} s (due check; floor 5 s)`);
  out.push(`  scheduler prefixes     ${(c.schedulerPrefixes ?? []).join(", ") || "(none)"}`);
  out.push(`  session retention      ${(c.sessionRetentionDays ?? 0) > 0 ? `${c.sessionRetentionDays} days` : "off (0)"}`);
  out.push(`  jobs                   ${jobs.length} valid, ${jobs.filter((j) => j.enabled).length} enabled${(loaded.dropped ?? 0) > 0 ? `, ${loaded.dropped} invalid row(s) dropped` : ""}`);
  out.push(...jobLines(c));
  return out;
}

export function helpText(configPath: string): string {
  const p = paths();
  const loaded = loadConfig(configPath);
  return [
    "CRONTAB — the machine's single clock: fires prompt sessions and scripts on an interval.",
    "",
    "What it does",
    "  Runs each enabled job when its interval since the last run has passed: a prompt job opens a fresh",
    "  OpenCode session and sends its prompt; a script job runs a command with no session.",
    "",
    "When it runs",
    "  - every tick (tickSeconds) — the config is re-read and due jobs fire; nothing fires while the master",
    "    switch or the job's own `enabled` is false; a prompt job with minIdleHours waits for that much idle;",
    "  - every minute — the scheduler's own finished sessions (30 min idle) are logged, then deleted;",
    "  - at most once an hour — sessions older than sessionRetentionDays are deleted (when > 0).",
    "",
    "Who keeps the clock",
    "  The core-brain service (core-brain-mcp) while it runs; OpenCode's own timer when it does not.",
    "",
    "Configured now",
    ...configuredNow(loaded),
    "",
    "Accepted commands",
    "  node crontab.mts help                  this text (also --help, -h, or no command)",
    "  node crontab.mts status                last run of each job (state.json) and its last sessions.log line",
    "  node crontab.mts <cmd> --config <path> read that config instead (env: CRONTAB_CONFIG)",
    "",
    "Where it is configured",
    `  ${loaded.file}`,
    "    — enabled, tickSeconds, schedulerPrefixes, sessionRetentionDays, schedules[] (id, type prompt|script,",
    "    cron or everySeconds or everyMinutes, recurring, client opencode|claude, enabled, title, prompt, agent,",
    "    minIdleHours, onlyIf, command, cwd, timeoutSeconds).",
    `    The file in force: CRONTAB_CONFIG, else the core-brain config's crontab.configFile, else ${path.join(HERE, "config.json")}.`,
    `  ${p.serviceFile} — URL and password of the OpenCode service (env: OPENCODE_SERVICE_FILE).`,
    "",
    "Where to look",
    `  ${p.stateFile} — { "<job id>": "<ISO instant of its last run>" }.`,
    `  ${p.sessionsLog} — one line per finished prompt session: when | title | id | duration | outcome | errors | deleted | detail.`,
    "  The log of who keeps the clock (journalctl --user -u core-brain-mcp, or OpenCode's) — `[crontab]` lines: fired, skipped, script exit codes, timeouts.",
    "",
    "When it is refused",
    "  An invalid job row (no id, no interval, prompt job without prompt, script job without command) is dropped;",
    "  a script still running skips its next run; without OpenCode running there is no session. help and status write nothing.",
  ].join("\n");
}

function lastLines(file: string, max = 2000): string[] | undefined {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "").slice(-max);
  } catch {
    return undefined;
  }
}

function titlePrefix(job: Schedule): string {
  const template = job.title && job.title.trim() !== "" ? job.title : "session-{timestamp}";
  const at = template.indexOf("{timestamp}");
  return at >= 0 ? template.slice(0, at) : template;
}

export function statusText(configPath: string): string {
  const p = paths();
  const loaded = loadConfig(configPath);
  const out = [`config ${loaded.file}`];
  if (loaded.missing || loaded.invalid) {
    out.push(loaded.missing ? "no config file — no jobs" : `config is not valid JSON — no jobs (${loaded.invalid})`);
    return out.join("\n");
  }
  let state: Record<string, string> = {};
  try {
    state = JSON.parse(fs.readFileSync(p.stateFile, "utf8")) ?? {};
  } catch {
    out.push(`no state file yet (${p.stateFile})`);
  }
  const log = lastLines(p.sessionsLog);
  if (log === undefined) out.push(`no sessions log yet (${p.sessionsLog})`);
  const config = loaded.config ?? {};
  const jobs = config.schedules ?? [];
  for (const job of jobs) {
    out.push(`${job.id} (${job.type}, ${job.enabled && config.enabled ? "active" : "inactive"})`);
    out.push(`  last run   ${state[job.id] ?? "never"}`);
    if (job.type === "script") {
      out.push("  last log   (script jobs write no sessions.log line; exit codes go to the host console)");
      continue;
    }
    const prefix = titlePrefix(job);
    const shared = jobs.filter((other) => other !== job && other.type !== "script" && titlePrefix(other) === prefix).map((o) => o.id);
    const line = (log ?? []).filter((l) => (l.split(" | ")[1] ?? "").startsWith(prefix)).at(-1);
    out.push(`  last log   ${line ?? `(no line with a title starting "${prefix}")`}`);
    if (shared.length > 0) out.push(`  note       title prefix "${prefix}" is shared with ${shared.join(", ")}: the line may belong to either`);
  }
  if (jobs.length === 0) out.push("no valid jobs in the config");
  return out.join("\n");
}

function main(): number {
  const { command, configPath } = parseArgs(process.argv.slice(2));
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(helpText(configPath));
    return 0;
  }
  if (command === "status") {
    console.log(statusText(configPath));
    return 0;
  }
  console.error(`${helpText(configPath)}\n\n(no command called "${command}")`);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  process.exitCode = main();
}
