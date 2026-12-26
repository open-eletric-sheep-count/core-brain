// Agents and helpers for each CLI, made from ONE neutral copy (global/agents, global/helpers) and the
// CLI's sheet (global/hosts/<cli>.json).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ONLY = /^<!-- only: ([\w, -]+?) -->\n([\s\S]*?)^<!-- end -->\n/gm;
const MARK = /\{\{([\w:]+)\}\}/g;

export function sheet(globalDir, host) {
  return JSON.parse(readFileSync(path.join(globalDir, "hosts", `${host}.json`), "utf8"));
}

function globMatches(name, pattern) {
  const expression = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  return expression.test(name);
}

export function render(text, host, name, data) {
  const chosen = text.replace(ONLY, (_, hosts, body) => (hosts.split(/[,\s]+/).includes(host) ? body : ""));
  return chosen.replace(MARK, (_, key) => {
    if (key.startsWith("tool:")) {
      const tool = key.slice(5);
      return `\`${data.tools?.[tool] ?? tool}\``;
    }
    if (key === "home" || key === "host") return data[key];
    if (!(key in (data.values ?? {}))) throw new Error(`${name}: no '${key}' in global/hosts/${host}.json`);
    return data.values[key];
  });
}

/** OpenCode's header is the neutral one; Claude Code wants a name and a quoted description. */
function header(text, host, name) {
  if (host !== "claude" || !text.startsWith("---\n")) return text;
  const end = text.indexOf("\n---\n", 4);
  const head = text.slice(4, end);
  const body = text.slice(end + 5);
  const description = head.match(/^description: (.*)$/m)[1];
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n${body}`;
}

/** { path relative to the CLI's folder: content } for every agent and helper of this CLI; `sourceDir` may hold another layer's agents. */
export function hostFiles(globalDir, host, sourceDir = globalDir) {
  const data = sheet(globalDir, host);
  const files = {};
  for (const kind of ["agents", "helpers"]) {
    const folder = path.join(sourceDir, kind);
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".md")).sort()) {
      if ((data.skip ?? []).some((pattern) => globMatches(file, pattern))) continue;
      let text = render(readFileSync(path.join(folder, file), "utf8"), host, file, data);
      if (kind === "agents") text = header(text, host, file.slice(0, -3));
      files[`${data[kind]}/${file}`] = Buffer.from(text);
    }
  }
  return files;
}
