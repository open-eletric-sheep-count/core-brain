import { existsSync } from "node:fs";
import path from "node:path";
import { hostFiles } from "../agents.mjs";
import { encodeJson, readJsonObject } from "../files.mjs";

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
    // The CLI's own file: only the core-brain server entry is merged in.
    const configFile = path.join(paths.opencode, "opencode.json");
    const config = readJsonObject(configFile);
    config.mcp ??= {};
    config.mcp.servers ??= {};
    config.mcp.servers["core-brain"] = {
      type: "local",
      command: [context.node, path.join(paths.opencode, "plugins", "core-brain", "mcp", "server.js")],
      environment: { CORE_BRAIN_HOME: paths.memoryHome },
    };
    plan.write(configFile, encodeJson(config));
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
