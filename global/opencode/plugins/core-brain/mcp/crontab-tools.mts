// crontab-tools.mts — the schedules of the `crontab` plugin as tools of the core-brain service, named
// and shaped like Claude Code's CronCreate / CronList / CronDelete, so an agent of either CLI already
// knows them. Unlike those, a schedule here is kept on disk and runs on this machine.
//
// The tools edit the config file in force (`configPathOf`): the one an install points the core-brain
// config at (`crontab.configFile`). Without one they only read: the plugin's own file is overwritten by
// the next install, so a change written there would be lost.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Cron = typeof import("../../crontab/cron.mts");
type Plugin = typeof import("../../crontab/index.ts");
/** Loaded on first use: without the crontab plugin the service's other tools still answer. */
let loaded: Promise<{ cron: Cron; plugin: Plugin }> | null = null;
const modules = () => (loaded ??= Promise.all([import("../../crontab/cron.mts"), import("../../crontab/index.ts")])
  .then(([cron, plugin]) => ({ cron, plugin })));

const PLUGIN_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..", "crontab");
type Row = Record<string, unknown>;

const SCHEDULE_FIELDS = {
  cron: { type: "string", description: "5-field cron, local time, as in CronCreate (\"7 * * * *\")." },
  prompt: { type: "string", description: "The prompt to run. {idleHours} and {timestamp} are filled in." },
  recurring: { type: "boolean", description: "false = runs once, then is removed. Default true." },
  client: { type: "string", description: "opencode (default) or claude." },
  agent: { type: "string", description: "The agent that runs it." },
  enabled: { type: "boolean", description: "Default true here." },
  minIdleHours: { type: "number", description: "Only after the machine rested this long." },
  cwd: { type: "string", description: "Folder it runs in (claude: default the home)." },
  title: { type: "string", description: "OpenCode session title template." },
};

export const CRONTAB_TOOLS = [
  { name: "crontab_create", description: "Schedule a prompt, like CronCreate but kept on disk. Run crontab_help for details.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Optional; made from the time when absent." }, ...SCHEDULE_FIELDS }, required: ["cron", "prompt"] } },
  { name: "crontab_list", description: "The schedules, with their next and last run. Run crontab_help for details.",
    inputSchema: { type: "object", properties: {} } },
  { name: "crontab_delete", description: "Remove a schedule by id. Run crontab_help for details.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "crontab_update", description: "Change fields of a schedule. Run crontab_help for details.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, ...SCHEDULE_FIELDS }, required: ["id"] } },
  { name: "crontab_run", description: "Run a schedule now, once. Run crontab_help for details.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "crontab_help", description: "How the schedules work.", inputSchema: { type: "object", properties: {} } },
];

/** The tools, listed only when the crontab plugin is there to run them. */
export async function crontabTools(): Promise<typeof CRONTAB_TOOLS> {
  return (await modules().then(() => true, () => false)) ? CRONTAB_TOOLS : [];
}

const HELP = `crontab — prompts and commands run on a schedule, by the always-on core-brain service.

Same shape as Claude Code's CronCreate: { cron, prompt, recurring }. Differences: a schedule is kept on
disk (it survives every session and restart), never expires, and runs on this machine:
  client "opencode"  a new OpenCode session gets the prompt (needs OpenCode running)
  client "claude"    \`claude -p <prompt> [--agent A]\` runs in cwd (default: the home)

Tools
  crontab_create { cron, prompt, recurring?, client?, agent?, id?, … }   returns the id
  crontab_list                         every schedule: when it runs next, when it ran last
  crontab_update { id, …fields }       change some fields
  crontab_delete { id }                remove it
  crontab_run { id }                   run it now, once (the gates minIdleHours/onlyIf still apply; a
                                       schedule or scheduler that is switched off does not run)

A new cron schedule waits for its next matching minute. recurring: false runs once and is removed.
Older rows may use everySeconds instead of cron, or type "script" with a command: listed, editable.
The file edited: the install's own (core-brain config "crontab.configFile"). Without it, read-only.`;

let configFile = (): string => path.join(PLUGIN_DIR, "config.json");
const writable = (): boolean => configFile() !== path.join(PLUGIN_DIR, "config.json");

function readDoc(): { enabled?: boolean; schedules: Row[] } & Row {
  try {
    const doc = JSON.parse(fs.readFileSync(configFile(), "utf8"));
    return { ...doc, schedules: Array.isArray(doc?.schedules) ? doc.schedules : [] };
  } catch {
    return { enabled: true, schedules: [] };
  }
}

function writeDoc(doc: Row): void {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

const READ_ONLY = () => `ERROR: the schedules are read-only here: no file of your own is configured (core-brain config ` +
  `"crontab": { "configFile": "<path>" }). The plugin's own file would be overwritten by the next install. Nothing changed.`;

/**
 * Why a run folder is refused, or null: it must be a folder of this user that other users cannot write.
 * Audit 2026-12-27 (hardening): any folder was accepted, and `claude -p` then ran there.
 */
function folderProblem(cwd: string, { resolveCwd }: Plugin): string | null {
  const folder = resolveCwd(cwd, PLUGIN_DIR, os.homedir());
  let stat: fs.Stats;
  try {
    stat = fs.statSync(folder);
  } catch {
    return `ERROR: cwd ${folder} is not a folder. Nothing changed.`;
  }
  if (!stat.isDirectory()) return `ERROR: cwd ${folder} is not a folder. Nothing changed.`;
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return `ERROR: cwd ${folder} is not yours. Nothing changed.`;
  if (stat.mode & 0o002) return `ERROR: cwd ${folder}: others can write there. Nothing changed.`;
  return null;
}

/** The fields a tool call may set, checked; the error names the first bad one. */
function fieldsOf(args: Row, { parseCron }: Cron): Row | string {
  const row: Row = {};
  for (const key of Object.keys(SCHEDULE_FIELDS)) if (args[key] !== undefined) row[key] = args[key];
  if (row.cron !== undefined && parseCron(row.cron) === null) return `ERROR: "${row.cron}" is not a 5-field cron (minute hour day month weekday).`;
  if (row.client !== undefined && row.client !== "opencode" && row.client !== "claude") return `ERROR: client is "opencode" or "claude".`;
  return row;
}

function describe(row: Row, state: Record<string, string>, now: number, { parseCron, nextMatch }: Cron, plugin: Plugin): string {
  const cron = parseCron(row.cron);
  const next = cron ? nextMatch(cron, now) : null;
  const when = cron ? `cron "${row.cron}"` : row.everySeconds || row.everyMinutes ? `every ${plugin.intervalSeconds(row as never)} s` : "no time";
  const parts = [
    `${row.id}`, when, row.enabled === true ? "on" : "off", row.type === "script" ? "script" : `client ${row.client ?? `${plugin.defaultClientOf()} (default)`}`,
    row.agent ? `agent ${row.agent}` : "", row.recurring === false ? "once" : "",
    next ? `next ${new Date(next).toLocaleString()}` : "", state[String(row.id)] ? `last ${state[String(row.id)]}` : "never ran",
  ].filter(Boolean);
  return `${parts.join(" · ")}\n    ${String(row.prompt ?? row.command ?? "")}`;
}

/** Runs one of the crontab tools, or null when the name is not one of them. */
export async function callCrontabTool(name: string, args: Row): Promise<string | null> {
  if (!CRONTAB_TOOLS.some((tool) => tool.name === name)) return null;
  if (name === "crontab_help") return HELP;
  const loadedModules = await modules().catch(() => null);
  if (!loadedModules) return "ERROR: the crontab plugin is not installed next to the core-brain service.";
  const { cron, plugin } = loadedModules;
  const { configPathOf, fire, parseConfig, readState } = plugin;
  configFile = () => configPathOf(PLUGIN_DIR);
  const doc = readDoc();
  if (name === "crontab_list") {
    const state = readState();
    const rows = doc.schedules.map((row) => describe(row, state, Date.now(), cron, plugin));
    return `file: ${configFile()}${writable() ? "" : " (read-only)"} · scheduler ${doc.enabled === false ? "OFF" : "on"}\n` +
      (rows.length ? rows.join("\n") : "no schedules");
  }
  const id = typeof args.id === "string" ? args.id.trim() : "";
  const index = doc.schedules.findIndex((row) => row.id === id);
  if (name === "crontab_run") {
    if (index < 0) return `ERROR: no schedule "${id}".`;
    if (doc.enabled === false) return "ERROR: the scheduler is switched off; only the USER switches it on. Nothing ran.";
    if (doc.schedules[index].enabled === false) {
      return `ERROR: "${id}" is switched off; ask the USER before crontab_update { enabled: true }. Nothing ran.`;
    }
    const config = parseConfig({ ...doc, enabled: true, schedules: [{ ...doc.schedules[index], enabled: true }] });
    const schedule = config.schedules?.[0];
    if (!schedule) return `ERROR: "${id}" is not a valid schedule; crontab_list shows it.`;
    return (await fire(schedule, config, readState())) ? `ran "${id}"` : `"${id}" did not run: see the service log.`;
  }
  if (!writable()) return READ_ONLY();
  const fields = fieldsOf(args, cron);
  if (typeof fields === "string") return fields;
  const refused = typeof fields.cwd === "string" ? folderProblem(fields.cwd, plugin) : null;
  if (refused) return refused;
  if (name === "crontab_create") {
    if (fields.cron === undefined || typeof fields.prompt !== "string" || !fields.prompt.trim()) {
      return "ERROR: crontab_create needs cron and prompt.";
    }
    const newId = id || `cron-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
    if (index >= 0 || doc.schedules.some((row) => row.id === newId)) return `ERROR: "${newId}" already exists: use crontab_update.`;
    doc.schedules.push({ id: newId, enabled: true, ...fields });
    writeDoc(doc);
    const next = cron.nextMatch(cron.parseCron(fields.cron)!, Date.now());
    return `created "${newId}"${next ? `, next run ${new Date(next).toLocaleString()}` : ""}`;
  }
  if (index < 0) return `ERROR: no schedule "${id}".`;
  if (name === "crontab_delete") {
    doc.schedules.splice(index, 1);
    writeDoc(doc);
    return `deleted "${id}"`;
  }
  if (doc.schedules[index].type === "script" && fields.cwd !== undefined) {
    return `ERROR: "${id}" is a script: its cwd changes only in ${configFile()}, never through a tool. Nothing changed.`;
  }
  doc.schedules[index] = { ...doc.schedules[index], ...fields };
  if (fields.cron !== undefined) delete doc.schedules[index].everySeconds;
  if (fields.cron !== undefined) delete doc.schedules[index].everyMinutes;
  writeDoc(doc);
  return `updated "${id}": ${Object.keys(fields).join(", ") || "nothing"}`;
}
