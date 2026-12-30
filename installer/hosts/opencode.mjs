import { existsSync } from "node:fs";
import path from "node:path";
import { hostFiles } from "../agents.mjs";
import { encodeJson, readClientJson, readJsonObject, sameJson } from "../files.mjs";
import { mergeConfig } from "../config-merge.mjs";

/**
 * The CLI's own file is the USER's: only core-brain's server entry is added, in its place. Inside it,
 * what is missing comes in and the program's path and memory folder are always corrected.
 */
function joinServerEntry({ plan, paths, node }) {
  const configFile = path.join(paths.opencode, "opencode.json");
  const wanted = {
    type: "local",
    command: [node, path.join(paths.opencode, "plugins", "core-brain", "mcp", "server.js")],
    environment: { CORE_BRAIN_HOME: paths.memoryHome },
  };
  const { value: before, problem } = readClientJson(configFile);
  if (problem) {
    const why = problem === "comments" ? "has comments, which a rewrite would lose" : "is not valid JSON";
    plan.note(`${configFile} ${why}: left as it is. Add this under mcp.servers by hand: "core-brain": ${JSON.stringify(wanted)}`);
    return;
  }
  const config = structuredClone(before);
  config.mcp ??= {};
  config.mcp.servers ??= {};
  const entry = mergeConfig(config.mcp.servers["core-brain"] ?? {}, wanted);
  entry.command = wanted.command;
  entry.environment = { ...entry.environment, CORE_BRAIN_HOME: wanted.environment.CORE_BRAIN_HOME };
  config.mcp.servers["core-brain"] = entry;
  if (!existsSync(configFile) || !sameJson(config, before)) plan.write(configFile, encodeJson(config));
}

export const opencode = {
  id: "opencode",
  label: "OpenCode",
  executable: "opencode",

  plan(context) {
    const { plan, repo, paths } = context;
    plan.copyTree(path.join(repo, "global", "opencode"), paths.opencode);
    for (const [relative, content] of Object.entries(hostFiles(path.join(repo, "global"), "opencode"))) {
      const file = path.resolve(paths.opencode, relative);
      if (!plan.changes.has(file)) plan.write(file, content);
    }
    joinServerEntry(context);
  },

  pluginsDir(paths) {
    return path.join(paths.opencode, "plugins");
  },

  unregister(paths) {
    const configFile = path.join(paths.opencode, "opencode.json");
    if (!existsSync(configFile)) return null;
    const config = readJsonObject(configFile);
    if (!config.mcp?.servers?.["core-brain"]) return null;
    delete config.mcp.servers["core-brain"];
    return { file: configFile, content: encodeJson(config) };
  },
};
