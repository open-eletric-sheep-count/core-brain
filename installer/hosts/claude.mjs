import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { hostFiles } from "../agents.mjs";
import { mergeConfig } from "../config-merge.mjs";
import { encodeJson, quotedPath, readJsonObject, sameJson } from "../files.mjs";

const OUR_HOOK_URL = /^http:\/\/127\.0\.0\.1:\d+\/hook\/claude(\/memory|\/changelog)?$/;
const OUR_INJECT = /core-brain[\\/]context-inject\.mts/;

/** The program's path, the port and the key: corrected even inside an entry the user kept. */
const ALWAYS_CORRECTED = ["type", "url", "headers", "command"];
const pick = (object, keys) => Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));

function ours(hook) {
  return OUR_HOOK_URL.test(hook.url ?? "") || OUR_INJECT.test(hook.command ?? "");
}

function withoutOurs(groups, which) {
  return (groups ?? [])
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !which(hook)) }))
    .filter((group) => group.hooks.length > 0);
}

/** The same registrations as global/claude/install-global.sh: one entry of ours per event, the user's kept. */
export function mergeClaudeHooks(settings, { port, injectCommand, token }) {
  const base = `http://127.0.0.1:${port}/hook/claude`;
  const headers = { Authorization: `Bearer ${token}` };
  const add = (event, matcher, hook, which) => {
    settings.hooks ??= {};
    const groups = settings.hooks[event] ?? [];
    const at = groups.findIndex((group) => (group.matcher ?? null) === matcher && (group.hooks ?? []).some(which));
    if (at < 0) {
      settings.hooks[event] = [...withoutOurs(groups, which), { ...(matcher ? { matcher } : {}), hooks: [hook] }];
      return;
    }
    const kept = groups.map((group, index) => (index === at ? group : { ...group, hooks: (group.hooks ?? []).filter((one) => !which(one)) }));
    const group = kept[at];
    const old = group.hooks.find(which);
    const updated = { ...mergeConfig(old, hook), ...pick(hook, ALWAYS_CORRECTED) };
    kept[at] = { ...group, hooks: group.hooks.filter((one) => one === old || !which(one)).map((one) => (one === old ? updated : one)) };
    settings.hooks[event] = kept.filter((one) => one.hooks.length > 0);
  };
  const exactly = (pattern) => (hook) => pattern.test(hook.url ?? "");
  add("PostToolUse", null, { type: "http", url: base, headers, timeout: 5 }, exactly(/^http:\/\/127\.0\.0\.1:\d+\/hook\/claude$/));
  for (const event of ["SessionStart", "SubagentStart"]) {
    add(event, null, { type: "command", command: injectCommand, timeout: 10 }, (hook) => OUR_INJECT.test(hook.command ?? ""));
  }
  const memory = { SessionStart: null, SubagentStart: null, UserPromptSubmit: null, PreCompact: null, PreToolUse: "mcp__core-brain__core_memory" };
  for (const [event, matcher] of Object.entries(memory)) {
    add(event, matcher, { type: "http", url: `${base}/memory`, headers, timeout: 10 }, exactly(/\/hook\/claude\/memory$/));
  }
  for (const event of ["UserPromptSubmit", "PostToolUse"]) {
    add(event, null, { type: "http", url: `${base}/changelog`, headers, timeout: 5 }, exactly(/\/hook\/claude\/changelog$/));
  }
  return settings;
}

function headersHelper({ paths, tokenFile, node }) {
  return `"${node}" "${path.join(paths.claude, "hooks", "core-brain", "core-brain-headers.mjs")}" "${tokenFile}"`;
}

function claudeJsonFile(paths) {
  return path.join(process.env.CLAUDE_CONFIG_DIR ?? paths.home, ".claude.json");
}

export const claude = {
  id: "claude",
  label: "Claude Code",
  executable: "claude",
  needsService: true,

  plan(context) {
    const { plan, repo, paths, port, token } = context;
    for (const [relative, content] of Object.entries(hostFiles(path.join(repo, "global"), "claude"))) {
      plan.write(path.join(paths.claude, relative), content);
    }
    const source = path.join(repo, "global", "claude");
    const inject = path.join(paths.claude, "hooks", "core-brain", "context-inject.mts");
    plan.write(inject, readFileSync(path.join(source, "hooks", "context-inject.mts")));
    plan.write(path.join(paths.claude, "hooks", "core-brain", "core-brain-headers.mjs"), readFileSync(path.join(source, "hooks", "core-brain-headers.mjs")));
    plan.writeIfMissing(path.join(paths.claude, "context-inject.json"), readFileSync(path.join(source, "context-inject.json")));
    const settingsFile = path.join(paths.claude, "settings.json");
    const before = readJsonObject(settingsFile);
    const settings = mergeClaudeHooks(structuredClone(before), { port, injectCommand: `node ${quotedPath(inject)}`, token });
    if (!existsSync(settingsFile) || !sameJson(settings, before)) plan.writeSecret(settingsFile, encodeJson(settings));
  },

  /** The MCP entry goes through the claude CLI when there is one: it owns ~/.claude.json while it runs. */
  register(context) {
    const url = `http://127.0.0.1:${context.port}/mcp`;
    const entry = { type: "http", url, headersHelper: headersHelper(context) };
    const file = claudeJsonFile(context.paths);
    const current = readJsonObject(file).mcpServers?.["core-brain"];
    if (current?.type === "http" && current.url === url && current.headersHelper === entry.headersHelper) return "already registered";
    if (context.useClaudeCli) {
      try {
        execFileSync("claude", ["mcp", "remove", "-s", "user", "core-brain"], { stdio: "ignore" });
      } catch {
        // Nothing to remove.
      }
      execFileSync("claude", ["mcp", "add-json", "-s", "user", "core-brain", JSON.stringify(entry)], { stdio: "ignore" });
      return "registered with the claude CLI";
    }
    const config = readJsonObject(file);
    config.mcpServers = { ...config.mcpServers, "core-brain": entry };
    context.plan.write(file, encodeJson(config));
    return `registered in ${file}`;
  },

  unregister(paths) {
    const changes = [];
    const settingsFile = path.join(paths.claude, "settings.json");
    if (existsSync(settingsFile)) {
      const settings = readJsonObject(settingsFile);
      for (const event of Object.keys(settings.hooks ?? {})) {
        settings.hooks[event] = withoutOurs(settings.hooks[event], ours);
        if (settings.hooks[event].length === 0) delete settings.hooks[event];
      }
      changes.push({ file: settingsFile, content: encodeJson(settings) });
    }
    const file = claudeJsonFile(paths);
    if (existsSync(file)) {
      const config = readJsonObject(file);
      if (config.mcpServers?.["core-brain"]) {
        delete config.mcpServers["core-brain"];
        changes.push({ file, content: encodeJson(config) });
      }
    }
    return changes;
  },
};
