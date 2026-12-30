import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { encodeJson, readJsonObject } from "../files.mjs";

const MEMORY_STATUS = "core-brain: original OpenCode automatic layer";
const CONTEXT_STATUS = "context-inject: OESC file context";
const CORE_BRAIN_TABLE = /^\s*\[\s*mcp_servers\s*\.\s*("core-brain(-skills)?"|core-brain(-skills)?)(\s*\.[^\]]*)?\]\s*$/;
const ANY_TABLE = /^\s*\[/;

export function commandLine(parts, platform = process.platform) {
  if (platform === "win32") {
    return parts.map((part) => (/[\s"]/.test(part) ? `"${part.replace(/"/g, '\\"')}"` : part)).join(" ");
  }
  return parts.map((part) => (/^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, "'\\''")}'`)).join(" ");
}

function hooksDisabled(toml) {
  let inFeatures = false;
  for (const line of toml.split("\n")) {
    if (ANY_TABLE.test(line)) inFeatures = /^\s*\[\s*features\s*\]\s*$/.test(line);
    else if (inFeatures && /^\s*(hooks|codex_hooks)\s*=\s*false\b/.test(line)) return true;
  }
  return false;
}

const MAIN_TABLE = /^\s*\[\s*mcp_servers\s*\.\s*("core-brain"|core-brain)\s*\]\s*$/;
const CORRECTED_KEY = /^\s*(url|http_headers|enabled)\s*=/;

/**
 * Joins core-brain's server into the user's file: its table stays where it is, with the user's own keys;
 * url, key and enabled are always corrected. Every other line stays as the user wrote it.
 */
export function mergeServer(toml, server) {
  const ours = [`url = ${JSON.stringify(server.url)}`,
    `http_headers = { "Authorization" = ${JSON.stringify(`Bearer ${server.token}`)} }`, "enabled = true"];
  const kept = [];
  let table = "other";
  let placed = false;
  for (const line of toml.split("\n")) {
    if (ANY_TABLE.test(line)) {
      table = MAIN_TABLE.test(line) && !placed ? "main" : CORE_BRAIN_TABLE.test(line) && !/core-brain\.|core-brain"\./.test(line) ? "dropped" : "other";
      if (table === "main") {
        kept.push(line, ...ours);
        placed = true;
        continue;
      }
    }
    if (table === "dropped") continue;
    if (table === "main" && CORRECTED_KEY.test(line)) continue;
    kept.push(line);
  }
  if (placed) return kept.join("\n");
  const head = kept.join("\n").trimEnd();
  return `${head ? head + "\n\n" : ""}[mcp_servers.core-brain]\n${ours.join("\n")}\n`;
}

export function removeServer(toml) {
  const kept = [];
  let dropping = false;
  for (const line of toml.split("\n")) {
    if (ANY_TABLE.test(line)) dropping = CORE_BRAIN_TABLE.test(line);
    if (!dropping) kept.push(line);
  }
  return kept.join("\n").trimEnd() + "\n";
}

/** Our handler goes last in each event; the user's handlers stay, ours from a previous install leaves. */
export function mergeHook(hooks, event, status, handler, matcher) {
  hooks.hooks ??= {};
  const entries = hooks.hooks[event] ?? [];
  if (!Array.isArray(entries)) throw new Error(`hooks.json: ${event} must be an array`);
  const others = entries
    .map((entry) => ({ ...entry, hooks: (entry.hooks ?? []).filter((item) => item.statusMessage !== status) }))
    .filter((entry) => entry.hooks.length > 0);
  hooks.hooks[event] = [...others, { ...(matcher ? { matcher } : {}), hooks: [{ ...handler, statusMessage: status, additionalContextLimit: 0 }] }];
}

export function removeHooks(hooks) {
  for (const [event, entries] of Object.entries(hooks.hooks ?? {})) {
    hooks.hooks[event] = entries
      .map((entry) => ({ ...entry, hooks: (entry.hooks ?? []).filter((item) => ![MEMORY_STATUS, CONTEXT_STATUS].includes(item.statusMessage)) }))
      .filter((entry) => entry.hooks.length > 0);
    if (hooks.hooks[event].length === 0) delete hooks.hooks[event];
  }
  return hooks;
}

export const codex = {
  id: "codex",
  label: "Codex",
  executable: "codex",

  plan(context) {
    const { plan, repo, paths, node } = context;
    const source = path.join(repo, "global", "codex");
    const configFile = path.join(paths.codex, "config.toml");
    const toml = existsSync(configFile) ? readFileSync(configFile, "utf8") : "";
    if (hooksDisabled(toml)) throw new Error("Codex hooks are disabled; enable them deliberately before installation");

    plan.copyTree(path.join(source, "rules"), path.join(paths.codex, "roles"));
    plan.copyTree(path.join(source, "helpers"), path.join(paths.codex, "helpers"));
    if (existsSync(path.join(source, "tools"))) plan.copyTree(path.join(source, "tools"), path.join(paths.codex, "tools"));
    // Memory and skills come from the core-brain-mcp service: Codex keeps no copy of the engine.
    plan.writeSecret(configFile, mergeServer(toml, { url: `http://127.0.0.1:${context.port}/mcp/codex`, token: context.token }));
    const memoryHook = path.join(paths.codex, "hooks", "core-brain", "core-brain-hook.mjs");
    plan.write(memoryHook, readFileSync(path.join(source, "hooks", "core-brain-hook.mjs")));

    const injector = path.join(paths.codex, "adapters", "context-inject");
    plan.copyTree(path.join(source, "adapters", "context-inject"), injector);

    const hooksFile = path.join(paths.codex, "hooks.json");
    const hooks = readJsonObject(hooksFile);
    const memoryCommand = commandLine([node, memoryHook, String(context.port), context.tokenFile]);
    for (const event of ["SessionStart", "UserPromptSubmit"]) {
      mergeHook(hooks, event, MEMORY_STATUS, { type: "command", command: memoryCommand });
    }
    const injectCommand = commandLine([node, path.join(injector, "codex-hook.mjs")]);
    mergeHook(hooks, "SessionStart", CONTEXT_STATUS, { type: "command", command: injectCommand, timeout: 10 }, "^(startup|clear|compact)$");
    mergeHook(hooks, "SubagentStart", CONTEXT_STATUS, { type: "command", command: injectCommand, timeout: 10 });
    plan.write(hooksFile, encodeJson(hooks));
  },

  unregister(paths) {
    const changes = [];
    const configFile = path.join(paths.codex, "config.toml");
    if (existsSync(configFile)) changes.push({ file: configFile, content: Buffer.from(removeServer(readFileSync(configFile, "utf8"))) });
    const hooksFile = path.join(paths.codex, "hooks.json");
    if (existsSync(hooksFile)) changes.push({ file: hooksFile, content: encodeJson(removeHooks(readJsonObject(hooksFile))) });
    return changes;
  },
};
