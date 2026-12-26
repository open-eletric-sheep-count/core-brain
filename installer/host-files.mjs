#!/usr/bin/env node
// Writes the agents and helpers of one CLI from the neutral copy, for the shell installers.
//   node installer/host-files.mjs --host opencode --target ~/.config/opencode [--skip-list FILE] [--dry-run]
//   node installer/host-files.mjs --host opencode --show agents/ORACLE.md [--append addendum.md]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { hostFiles, render, sheet } from "./agents.mjs";

const GLOBAL = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "global");

const { values: options } = parseArgs({
  options: {
    host: { type: "string" },
    source: { type: "string", default: GLOBAL },
    target: { type: "string" },
    show: { type: "string" },
    append: { type: "string" },
    "skip-list": { type: "string" },
    "dry-run": { type: "boolean", default: false },
  },
});
if (!options.host) throw new Error("--host is required");

const files = hostFiles(GLOBAL, options.host, options.source);

if (options.show) {
  if (!(options.show in files)) throw new Error(`no ${options.show} for ${options.host}`);
  process.stdout.write(files[options.show]);
  if (options.append) {
    const text = render(readFileSync(options.append, "utf8"), options.host, path.basename(options.append), sheet(GLOBAL, options.host));
    process.stdout.write(`\n\n---\n\n${text}`);
  }
} else {
  const target = (options.target ?? sheet(GLOBAL, options.host).home).replace(/^~(?=$|\/)/, homedir());
  const skipped = new Set(options["skip-list"] ? readFileSync(options["skip-list"], "utf8").split("\n").filter(Boolean) : []);
  const changed = Object.keys(files).filter((name) => {
    if (skipped.has(name)) return false;
    const file = path.join(target, name);
    return !existsSync(file) || !readFileSync(file).equals(files[name]);
  });
  if (!options["dry-run"]) {
    for (const name of changed) {
      mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
      writeFileSync(path.join(target, name), files[name]);
    }
  }
  const verb = options["dry-run"] ? "to write" : "written";
  console.log(`    agents and helpers: ${Object.keys(files).length - changed.length} same (untouched) · ${changed.length} ${verb}`);
}
