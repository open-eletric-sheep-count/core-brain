// The Claude Code wiring for global/claude/install-global.sh, with the same code as the npm installer:
// the service key, the hooks in settings.json and the MCP entry.
// Usage: node claude-layer.mjs --claude DIR --memory-home DIR --port N --inject COMMAND [--new-token]
import path from "node:path";
import { parseArgs } from "node:util";
import { encodeJson, Plan, readJsonObject } from "./files.mjs";
import { claude, mergeClaudeHooks } from "./hosts/claude.mjs";
import { ensureToken, tokenFile, wantsNewToken } from "./service-token.mjs";

const { values } = parseArgs({
  options: {
    claude: { type: "string" },
    "memory-home": { type: "string" },
    port: { type: "string" },
    inject: { type: "string" },
    "new-token": { type: "boolean", default: false },
    "no-cli": { type: "boolean", default: false },
  },
});
const paths = { claude: path.resolve(values.claude), home: path.dirname(path.resolve(values.claude)), memoryHome: path.resolve(values["memory-home"]) };
const keyFile = tokenFile(paths.memoryHome);
const renew = await wantsNewToken(keyFile, { renew: values["new-token"], yes: false });
const { token, status } = ensureToken(keyFile, { renew, dryRun: false });
console.log(`    service key: ${status} (${keyFile})`);

const plan = new Plan();
const settingsFile = path.join(paths.claude, "settings.json");
plan.writeSecret(settingsFile, encodeJson(mergeClaudeHooks(readJsonObject(settingsFile), { port: Number(values.port), injectCommand: values.inject, token })));
const { written } = plan.apply();
console.log(written.length ? `    hooks: registered in ${settingsFile}` : "    hooks: already registered (untouched)");

const context = { plan: new Plan(), paths, port: Number(values.port), node: process.execPath, tokenFile: keyFile, useClaudeCli: !values["no-cli"] };
const registration = claude.register(context);
context.plan.apply();
console.log(`    mcp: core-brain ${registration}`);
