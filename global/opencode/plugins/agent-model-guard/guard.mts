#!/usr/bin/env node
// guard.mts — agent-model-guard's command line: `help` prints the manual with the limits READ FROM
// THE LIVE CONFIG. Read-only: it never launches, never writes the log or the ledger.
//
// The config path, the section and the limits are resolved by launch-rules.ts — the same functions
// the plugin calls — so the limits printed are exactly the limits the plugin enforces.
// Node strips the types itself (23.6+; the installer requires 24).
//
// Usage: node guard.mts [help]    (env: CORE_BRAIN_HOME)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG_SECTION, configFileFor, resolveOptions, sectionOf } from "./launch-rules.ts";

/** What the plugin would read now: the file, its section, and why it falls back to no limits. */
interface ReadConfig {
  file: string;
  section?: Record<string, unknown>;
  note?: string;
}

const HERE = path.dirname(new URL(import.meta.url).pathname);

/** What the plugin would read now, and why. */
function readConfig(): ReadConfig {
  const file = configFileFor(process.env, os.homedir());
  if (!fs.existsSync(file)) return { file, note: "no config file — the guard runs with no limits" };
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { file, note: `the config file is not valid JSON — the guard runs with no limits (${(error as Error).message})` };
  }
  const section = doc !== null && typeof doc === "object" ? (doc as Record<string, unknown>)[CONFIG_SECTION] : undefined;
  const has = section !== null && typeof section === "object";
  return { file, section: sectionOf(doc), note: has ? undefined : `no "${CONFIG_SECTION}" section — the guard runs with no limits` };
}

const limit = (n: number): string => (n === Infinity ? "no limit" : String(n));

function configuredNow(): string[] {
  const read = readConfig();
  const options = resolveOptions(read.section);
  const out = [`  config file            ${read.file}${process.env.CORE_BRAIN_HOME !== undefined ? " (from CORE_BRAIN_HOME)" : ""}`];
  if (read.note) out.push(`  (${read.note})`);
  out.push(`  enabled                ${options.enabled ? "yes" : "no (the guard does nothing)"}`);
  const engines = Object.entries(options.engines);
  if (engines.length === 0) out.push("  engines                none listed — no launch is limited");
  for (const [name, l] of engines) {
    out.push(`  engine ${name.padEnd(15)} maxDepth=${limit(l.maxDepth)}  maxChildren=${limit(l.maxChildren)} (alive per session)`);
  }
  if (engines.length > 0) out.push("  any other engine       no limit");
  out.push(`  launch actions         ${options.launchActions.join(", ")}`);
  out.push(`  launch tools           ${options.launchTools.join(", ")}`);
  out.push(`  stale launch after     ${options.maxLaunchMinutes} min (a launch that never returns is swept)`);
  const configPaths = options.configPaths.length > 0
    ? options.configPaths
    : [path.join(os.homedir(), ".config", "opencode", "opencode.json"), path.join(os.homedir(), ".config", "opencode", "opencode.jsonc")];
  out.push(`  agents' models from    ${configPaths.join(", ")}`);
  out.push("  (plugin options in opencode.json, if any, override this section key by key; they are not read here)");
  return out;
}

export function helpText(): string {
  const state = path.join(os.homedir(), ".local", "state", "opencode");
  return [
    "AGENT-MODEL-GUARD — limits subagent launches per engine: chain depth and children alive per session.",
    "",
    "What it does",
    "  Refuses a subagent launch, before the child session exists, when the engine the child will run on",
    "  has a limit and the launching session is already too deep or already has too many children alive on it.",
    "",
    "When it runs",
    "  - on every permission check of a launch action (task, subagent) — judged against the child's engine;",
    "  - on every launch tool call and return — written to the launch ledger;",
    "  - never for an engine with no entry, and never while enabled is false; service unreachable = allowed.",
    "",
    "Configured now",
    ...configuredNow(),
    "",
    "Accepted commands",
    `  node ${path.join(HERE, "guard.mts")} help        this text (also --help, -h, or no command)`,
    `  bash ${path.join(HERE, "launch-ledger.sh")} [N]   the last N launches in plain language (default 40)`,
    `  bash ${path.join(HERE, "launch-ledger.sh")} help  the ledger reader's own help`,
    "",
    "Where it is configured",
    `  ${configFileFor(process.env, os.homedir())} — section "${CONFIG_SECTION}": enabled (default true),`,
    "    engines { <provider id>: { maxDepth, maxChildren } } (exact name, case ignored; maxConcurrent = maxChildren),",
    "    launchActions, launchTools (default task, subagent), maxLaunchMinutes (default 30), configPaths.",
    "    Set CORE_BRAIN_HOME to read <CORE_BRAIN_HOME>/config.json instead.",
    `  ${process.env.OPENCODE_SERVICE_FILE ?? path.join(state, "service.json")} — URL and password of the OpenCode service the children are counted from.`,
    "",
    "Where to look",
    `  ${path.join(state, "agent-model-guard.log")} — "guard ready …", "launch reserved … engine= depth= running=", "DENIED depth|children …".`,
    `  ${path.join(state, "launches.jsonl")} — the ledger: launch_evaluated, refused, returned, stale (one JSON object per line).`,
    "",
    "When it is refused",
    "  A launch is refused when depth + 1 > maxDepth, or when the session already has maxChildren children alive",
    "  (or reserved) on the child's engine; the refusal names the engine and the limit, and no child is created.",
    "  guard.mts refuses an unknown command (exit 2). help writes nothing.",
  ].join("\n");
}

function main(): number {
  const command = process.argv[2] ?? "help";
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(helpText());
    return 0;
  }
  console.error(`${helpText()}\n\n(no command called "${command}")`);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  process.exitCode = main();
}
