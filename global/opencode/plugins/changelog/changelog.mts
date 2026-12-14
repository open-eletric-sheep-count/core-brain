#!/usr/bin/env node
// changelog.mts — the command line of the `changelog` plugin: help, check, show, stale.
// Zero dependencies. Exit 0 = fine, 1 = a problem was found, 2 = bad usage.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { compareVersions, FEED_SUFFIX, formatEntry, loadFeeds, sourceOfFileName, validateFeed } from "./feed.mts";
import type { Feed } from "./feed.mts";

const DEFAULT_DIR = path.join(os.homedir(), ".config", "opencode", "changelogs.d");

function help(): void {
  console.log(`changelog — the agent-facing changelog feeds, one JSON file per source

What it does
  Every session is told, once, what changed in the tools and services it uses since it last looked.
  This command checks and shows the feeds the plugin reads.

Configured now
  folder                 ${DEFAULT_DIR}

Accepted commands
  changelog.mts check [file-or-folder]        validate feeds (default: the folder above)
  changelog.mts show [source] [--since V]     print entries (all sources, or one; newer than V)
  changelog.mts stale <feed> <path>...        fail when git shows a commit under <path> newer
                                              than the feed's top entry date (version not bumped)
  changelog.mts help                          this text

Where it is configured
  <plugin>/config.json — dir, recentDays, maxEntries, renamedWarnings, enabled.
  Feed format: <plugin>/README.md, section "Feed format".

When it is refused
  An invalid feed is never delivered; check names every rule it breaks.`);
}

function check(target: string | undefined): number {
  const where = target ?? DEFAULT_DIR;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(where);
  } catch {
    console.error(`no such file or folder: ${where}`);
    return 1;
  }
  if (stat.isFile()) {
    let feed: Feed;
    try {
      feed = JSON.parse(fs.readFileSync(where, "utf8")) as Feed;
    } catch (error) {
      console.log(`INVALID ${where}\n  not valid JSON: ${(error as Error).message}`);
      return 1;
    }
    const source = sourceOfFileName(path.basename(where));
    if (source === null) {
      console.log(`INVALID ${where}\n  a feed's file name must end in ${FEED_SUFFIX}`);
      return 1;
    }
    const problems = validateFeed(feed, source);
    if (problems.length === 0) {
      console.log(`ok ${where} (${feed.source} ${feed.version}, ${feed.entries.length} entries)`);
      return 0;
    }
    console.log(`INVALID ${where}\n${problems.map((p) => `  ${p}`).join("\n")}`);
    return 1;
  }
  const { feeds, rejected } = loadFeeds(where);
  for (const feed of feeds) console.log(`ok ${feed.file} (${feed.source} ${feed.version}, ${feed.entries.length} entries)`);
  for (const bad of rejected) console.log(`INVALID ${bad.file}\n${bad.problems.map((p) => `  ${p}`).join("\n")}`);
  if (feeds.length === 0 && rejected.length === 0) console.log(`no feeds in ${where}`);
  return rejected.length > 0 ? 1 : 0;
}

function show(args: string[]): number {
  let since: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--since") since = args[++i];
    else rest.push(args[i]);
  }
  const { feeds } = loadFeeds(process.env.CHANGELOG_DIR ?? DEFAULT_DIR);
  const chosen = rest[0] ? feeds.filter((f) => f.source === rest[0]) : feeds;
  if (chosen.length === 0) {
    console.log(rest[0] ? `no source called "${rest[0]}"` : "no feeds");
    return rest[0] ? 1 : 0;
  }
  for (const feed of chosen) {
    const entries = since ? feed.entries.filter((e) => compareVersions(e.version, since) > 0) : feed.entries;
    console.log(`${feed.source} — ${feed.version}`);
    console.log(entries.length ? entries.map(formatEntry).join("\n") : "  (nothing newer)");
    console.log("");
  }
  return 0;
}

function stale(feedFile: string | undefined, paths: string[]): number {
  if (!feedFile || paths.length === 0) {
    console.error("usage: changelog.mts stale <source>.changelog-feed.json <path>...");
    return 2;
  }
  const feed = JSON.parse(fs.readFileSync(feedFile, "utf8")) as Partial<Feed>;
  const top = feed.entries?.[0]?.date ?? "";
  let last = "";
  try {
    const absolute = paths.map((p) => path.resolve(p));
    const first = absolute[0];
    const cwd = fs.existsSync(first) && fs.statSync(first).isDirectory() ? first : path.dirname(first);
    last = execFileSync("git", ["log", "-1", "--format=%cs", "--", ...absolute], {
      cwd,
      encoding: "utf8",
    }).trim();
  } catch (error) {
    console.error(`git log failed: ${(error as Error).message}`);
    return 2;
  }
  if (!last) {
    console.log(`no commit under ${paths.join(" ")}`);
    return 0;
  }
  if (last > top) {
    console.log(`STALE ${feed.source}: last commit under the paths is ${last}, top entry is ${top}. ` +
      "If that commit changed how an agent works, add an entry and bump the version.");
    return 1;
  }
  console.log(`ok ${feed.source}: top entry ${top}, last commit ${last}`);
  return 0;
}

const [command, ...args] = process.argv.slice(2);
let code: number;
switch (command) {
  case undefined:
  case "help":
  case "--help":
    help();
    code = 0;
    break;
  case "check":
    code = check(args[0]);
    break;
  case "show":
    code = show(args);
    break;
  case "stale":
    code = stale(args[0], args.slice(1));
    break;
  default:
    console.error(`unknown command "${command}" — changelog.mts help`);
    code = 2;
}
process.exit(code);
