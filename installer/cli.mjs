import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { atomicWrite, encodeJson, Plan, readJsonObject } from "./files.mjs";
import { claude } from "./hosts/claude.mjs";
import { codex } from "./hosts/codex.mjs";
import { opencode } from "./hosts/opencode.mjs";
import { mergedPolicy } from "./policy.mjs";
import { installRuntime } from "./runtime.mjs";
import { installService, removeService } from "./service.mjs";
import { ensureToken, tokenFile } from "./service-token.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOSTS = { opencode, codex, claude };
const DEFAULT_PORT = 7130;

const USAGE = `core-brain — memory, agents, skills and plugins for OpenCode, Codex and Claude Code

Usage: npx @oesc/core-brain <command> [options]

Commands:
  install     ask which clients to install for, and which one is the main one, then install
  update      install again with the answers of the last install
  reset-token make a new service key and give it to every client (when the old one is lost or leaked)
  doctor      check that what was installed is there and running
  uninstall   remove what the installer added; your memories stay

Options:
  --clients LIST     opencode,codex,claude (default: ask; with --yes, the ones found on this machine)
  --main CLIENT      the main client, where the dreams run (default: the first chosen)
  --yes              no questions: take the options and the defaults
  --dry-run          show what would change; write nothing
  --new-token        make a new service key (install never asks: it keeps the key it finds)
  --memory-home DIR  where the memories live (default ~/.config/core-brain)
  --agent NAME       OpenCode identity with automatic memory; repeatable (default ORACLE)
  --port N           port of the core-brain service (default ${DEFAULT_PORT})
  --no-service       do not install the core-brain-mcp service
  --no-runtime       do not install the embedding runtime
  --home DIR         treat DIR as the home folder (for tests)
`;

function options(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      clients: { type: "string" },
      main: { type: "string" },
      yes: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "new-token": { type: "boolean", default: false },
      "memory-home": { type: "string" },
      agent: { type: "string", multiple: true, default: [] },
      port: { type: "string" },
      "no-service": { type: "boolean", default: false },
      "no-runtime": { type: "boolean", default: false },
      home: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  return { command: positionals[0] ?? "help", ...values };
}

export function resolvePaths(home, memoryHomeOption, useEnvironment) {
  const env = useEnvironment ? process.env : {};
  const memoryHome = path.resolve(memoryHomeOption ?? env.CORE_BRAIN_HOME ?? path.join(home, ".config", "core-brain"));
  const paths = {
    home,
    opencode: path.resolve(env.OPENCODE_CONFIG_DIR ?? path.join(home, ".config", "opencode")),
    codex: path.resolve(env.CODEX_HOME ?? path.join(home, ".codex")),
    skills: path.join(memoryHome, "skills"),
    claude: path.resolve(env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude")),
    memoryHome,
    runtime: path.resolve(env.CORE_BRAIN_RUNTIME_DIR ?? path.join(memoryHome, "runtime")),
    models: path.resolve(env.CORE_BRAIN_MODELS_DIR ?? path.join(memoryHome, "models")),
  };
  for (const destination of Object.values(paths).filter((value) => value !== home)) {
    if (destination === path.parse(destination).root || destination === home || destination.startsWith(REPO + path.sep)) {
      throw new Error(`Choose a dedicated destination outside the core-brain package: ${destination}`);
    }
  }
  return paths;
}

function onPath(executable) {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD").split(";") : [""];
  return (process.env.PATH ?? "").split(path.delimiter).some((folder) =>
    extensions.some((extension) => folder && existsSync(path.join(folder, executable + extension))));
}

function manifestFile(paths) {
  return path.join(paths.memoryHome, "install.json");
}

function readManifest(paths) {
  return existsSync(manifestFile(paths)) ? readJsonObject(manifestFile(paths)) : null;
}

function parseClients(value) {
  const clients = value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const unknown = clients.filter((client) => !HOSTS[client]);
  if (unknown.length) throw new Error(`Unknown client: ${unknown.join(", ")} (choose from ${Object.keys(HOSTS).join(", ")})`);
  if (clients.length === 0) throw new Error("Choose at least one client");
  return [...new Set(clients)];
}

async function choose(opts, previous) {
  const found = Object.values(HOSTS).filter((host) => onPath(host.executable)).map((host) => host.id);
  const fallback = previous?.clients ?? (found.length ? found : ["opencode"]);
  let clients = opts.clients ? parseClients(opts.clients) : fallback;
  let main = opts.main ?? previous?.main;
  if (!opts.yes && process.stdin.isTTY) {
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log(`Clients found on this machine: ${found.length ? found.join(", ") : "none"}`);
      const answer = await ask.question(`Install for which clients? [${clients.join(",")}] `);
      if (answer.trim()) clients = parseClients(answer);
      const mainAnswer = await ask.question(`Which one is the main client, where the dreams run? [${main && clients.includes(main) ? main : clients[0]}] `);
      if (mainAnswer.trim()) main = mainAnswer.trim().toLowerCase();
    } finally {
      ask.close();
    }
  }
  if (!main || !clients.includes(main)) main = clients[0];
  return { clients, main };
}

/** Removes each leftover, then every folder it leaves empty, never going above its root. */
function removeLeftovers(files, roots) {
  const resolvedRoots = roots.map((root) => path.resolve(root));
  for (const file of files) {
    rmSync(file, { force: true });
    let folder = path.dirname(file);
    while (!resolvedRoots.includes(folder) && resolvedRoots.some((root) => folder.startsWith(root + path.sep))
      && existsSync(folder) && readdirSync(folder).length === 0) {
      rmdirSync(folder);
      folder = path.dirname(folder);
    }
  }
}

async function install(opts, home, useEnvironment, previous) {
  const paths = resolvePaths(home, opts["memory-home"] ?? previous?.paths?.memoryHome, useEnvironment);
  const { clients, main } = await choose(opts, previous ?? readManifest(paths));
  const port = Number(opts.port ?? previous?.port ?? process.env.CORE_BRAIN_MCP_PORT ?? DEFAULT_PORT);
  const dryRun = opts["dry-run"];
  const useClaudeCli = useEnvironment && onPath("claude");
  const plan = new Plan();
  const keyFile = tokenFile(paths.memoryHome);
  const { token, status: tokenStatus } = ensureToken(keyFile, { renew: Boolean(opts["new-token"]), dryRun });
  const context = { plan, repo: REPO, paths, node: process.execPath, port, useClaudeCli, token, tokenFile: keyFile };

  for (const client of clients) HOSTS[client].plan(context);
  plan.copyTree(path.join(REPO, "global", "skills"), paths.skills);
  const pluginsDir = clients.includes("opencode") ? opencode.pluginsDir(paths) : path.join(paths.memoryHome, "plugins");
  const needsService = clients.includes("claude") || clients.includes("codex");
  if (!clients.includes("opencode") && needsService) {
    plan.copyTree(path.join(REPO, "global", "opencode", "plugins"), pluginsDir);
  }
  const policyFile = path.join(paths.memoryHome, "config.json");
  plan.write(policyFile, encodeJson(mergedPolicy({
    policyFile, pluginsDir: path.join(REPO, "global", "opencode", "plugins"), clients, opencodeAgents: opts.agent, mainClient: main,
  })));
  if (clients.includes("claude") && !useClaudeCli) claude.register(context);

  const pending = plan.pending();
  const previousCreated = previous?.created ?? readManifest(paths)?.created ?? [];
  const pruneRoots = [paths.skills, pluginsDir];
  const leftovers = plan.leftovers(previousCreated, pruneRoots);
  const report = [`clients: ${clients.join(", ")} · main: ${main}`, `service key: ${tokenStatus} (${keyFile})`, `files to write: ${pending.size}`];
  if (leftovers.length) report.push(`files no longer shipped, ${dryRun ? "to remove" : "removed"}: ${leftovers.length}`);
  if (dryRun) {
    for (const file of [...pending.keys(), ...leftovers]) report.push(`  ${file}`);
  } else {
    const { created } = plan.apply();
    removeLeftovers(leftovers, pruneRoots);
    const removed = new Set(leftovers);
    atomicWrite(manifestFile(paths), encodeJson({
      version: JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")).version,
      clients, main, port, paths,
      created: [...new Set([...previousCreated.map((file) => path.resolve(file)), ...created])].filter((file) => !removed.has(file)),
    }), 0o600);
    if (clients.includes("claude") && useClaudeCli) report.push(`claude mcp: ${claude.register(context)}`);
  }
  if (!opts["no-runtime"]) report.push(`runtime: ${installRuntime({ pluginsDir: path.join(REPO, "global", "opencode", "plugins"), runtimeDir: paths.runtime, dryRun })}`);
  if (needsService && !opts["no-service"]) {
    report.push(`service: ${installService({ platform: process.platform, home, node: process.execPath, pluginsDir, port, logDir: paths.memoryHome, dryRun }).status}`);
  }
  for (const note of plan.notes) report.push(`to do by hand: ${note}`);
  report.push(dryRun ? "dry run: nothing was written" : `done. Restart ${clients.map((client) => HOSTS[client].label).join(", ")}, then run: npx @oesc/core-brain doctor`);
  console.log(report.join("\n"));
}

async function doctor(home, useEnvironment, opts) {
  const paths = resolvePaths(home, opts["memory-home"], useEnvironment);
  const manifest = readManifest(paths);
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok, detail });
  check("node 24 or newer", Number(process.versions.node.split(".")[0]) >= 24, process.version);
  if (!manifest) {
    check("installed", false, `no ${manifestFile(paths)}: run install`);
  } else {
    const p = manifest.paths;
    const expected = {
      opencode: path.join(p.opencode, "plugins", "core-brain", "mcp", "server.js"),
      codex: path.join(p.codex, "hooks", "core-brain", "core-brain-hook.mjs"),
      claude: path.join(p.claude, "hooks", "core-brain", "context-inject.mts"),
    };
    for (const client of manifest.clients) check(`${HOSTS[client].label} files`, existsSync(expected[client]), expected[client]);
    check("memory policy", existsSync(path.join(p.memoryHome, "config.json")), path.join(p.memoryHome, "config.json"));
    check("embedding runtime", existsSync(path.join(p.runtime, "node_modules")), p.runtime);
    if (manifest.clients.includes("claude") || manifest.clients.includes("codex")) {
      const url = `http://127.0.0.1:${manifest.port}/mcp`;
      let status = 0;
      try {
        const token = existsSync(tokenFile(p.memoryHome)) ? readFileSync(tokenFile(p.memoryHome), "utf8").trim() : "";
        status = (await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) })).status;
      } catch {
        status = 0;
      }
      check("core-brain-mcp service", status !== 0, url);
      if (status !== 0) check("service key accepted", status !== 403, status === 403 ? "run: npx @oesc/core-brain reset-token" : "");
    }
  }
  for (const { name, ok, detail } of checks) console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (checks.some((item) => !item.ok)) process.exitCode = 1;
}

function uninstall(home, useEnvironment, opts) {
  const paths = resolvePaths(home, opts["memory-home"], useEnvironment);
  const manifest = readManifest(paths);
  if (!manifest) throw new Error(`Nothing to uninstall: no ${manifestFile(paths)}`);
  const dryRun = opts["dry-run"];
  const lines = [];
  if ((manifest.clients.includes("claude") || manifest.clients.includes("codex")) && !opts["no-service"]) {
    lines.push(dryRun ? "would remove the core-brain-mcp service" : `service: ${removeService({ platform: process.platform, home })}`);
  }
  const plan = new Plan();
  for (const client of manifest.clients) {
    const changes = HOSTS[client].unregister(manifest.paths);
    for (const change of [changes].flat().filter(Boolean)) plan.write(change.file, change.content);
  }
  const memoryData = (file) => file.startsWith(path.join(manifest.paths.memoryHome) + path.sep) && !["plugins", "skills"].some((folder) => file.startsWith(path.join(manifest.paths.memoryHome, folder) + path.sep));
  const removable = manifest.created.filter((file) => !plan.changes.has(path.resolve(file)) && !memoryData(file));
  if (dryRun) {
    lines.push(`would update ${plan.pending().size} configuration file(s) and delete ${removable.length} file(s)`);
  } else {
    plan.apply();
    const roots = new Set(Object.values(manifest.paths));
    for (const file of removable) {
      rmSync(file, { force: true });
      for (let folder = path.dirname(file); !roots.has(folder) && existsSync(folder) && readdirSync(folder).length === 0; folder = path.dirname(folder)) {
        rmdirSync(folder);
      }
    }
    rmSync(manifestFile(paths), { force: true });
    lines.push(`removed ${removable.length} file(s); your memories in ${manifest.paths.memoryHome} were kept`);
  }
  console.log(lines.join("\n"));
}

/** The logo the user sees first: in colour on a terminal that takes it, plain text anywhere else. */
function showLogo(stream = process.stdout) {
  const colour = stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb";
  const file = path.join(REPO, "docs", "images", colour ? "logo-color.txt" : "logo.txt");
  if (existsSync(file)) stream.write(`${readFileSync(file, "utf8")}\n`);
  const { version } = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8"));
  stream.write(`  Core Brain v${version}\n\n`);
}

export async function main(argv = process.argv.slice(2)) {
  const opts = options(argv);
  if (opts.command === "install" || opts.command === "update") showLogo();
  const home = path.resolve(opts.home ?? os.homedir());
  const useEnvironment = !opts.home;
  if (opts.help || opts.command === "help") return console.log(USAGE);
  if (opts.command === "install") return install(opts, home, useEnvironment, null);
  if (opts.command === "update" || opts.command === "reset-token") {
    const manifest = readManifest(resolvePaths(home, opts["memory-home"], useEnvironment));
    if (!manifest) throw new Error("Nothing installed yet: run install");
    return install({ ...opts, yes: true, "new-token": opts["new-token"] || opts.command === "reset-token" }, home, useEnvironment, manifest);
  }
  if (opts.command === "doctor") return doctor(home, useEnvironment, opts);
  if (opts.command === "uninstall") return uninstall(home, useEnvironment, opts);
  throw new Error(`Unknown command: ${opts.command}\n\n${USAGE}`);
}

