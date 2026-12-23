// changelog — OpenCode V2 plugin. Claude Code runs it through the core-brain service (core-brain/mcp/claude-changelog.mts).
//
// Tells every session, once, what changed in the tools and services it uses since it last looked.
// Each project drops ONE JSON feed in `~/.config/opencode/changelogs.d/<source>.changelog-feed.json` (core-brain,
// Jarvis, taulukko, …); this plugin reads them all. Nobody calls an API and no service has to be up:
// a feed is a file, so a notice about a service that is down still arrives.
//
// Why it exists (2026-12-13): a session reopened after the Jarvis renamed `voice_temporary_*` to
// `voice_transfer_*` kept using the old names. The old notices failed in three ways: the Jarvis one
// was a pointer placed in the system prompt of ONE model call (gone on the next), the core-brain one
// delivered its whole file to every new session, and neither was bumped when things changed.
//
// What it does:
//   * prompt hook — on each admitted prompt, for each feed, the entries this session has not seen are
//     delivered as ONE durable synthetic message (it stays in the transcript). A session never seen
//     before hears the entries since the older of its creation day and today-minus-recentDays.
//   * tool hook — when a call (direct, or inside Code Mode's `execute`) contains a name a feed marks
//     as renamed, the session is told the new name, once per session and name.
//   * tools — `changelog { source?, since? }` to ask on purpose, `changelog_help { topic? }`.
//
// Several plugin instances load at once (measured: 8 per reload). Every delivery is claimed first by
// creating a file with `wx`: only one instance wins, so a notice never arrives eight times.
//
// Module shape: default export is a PLAIN OBJECT { id, setup } with no runtime import of the plugin
// package (same as the other OESC plugins).

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareVersions,
  findOldNames,
  folderStamp,
  formatEntry,
  formatFeedBlock,
  formatNotice,
  loadFeeds,
  NOTICE_MARKER,
  pendingEntries,
  renamedIndex,
} from "./feed.mts";

const VERSION = "1.0.0";

interface Registration {
  dispose(): void | Promise<void>;
}

interface PromptEvent {
  readonly sessionID: string;
  prompt: { text?: unknown };
}

interface ToolEvent {
  tool: string;
  sessionID?: string;
  id?: string;
  input?: Record<string, unknown>;
}

interface PluginContext {
  options?: Record<string, unknown>;
  session?: {
    hook?(name: "prompt", cb: (event: PromptEvent) => void | Promise<void>): Promise<Registration>;
    synthetic?(input: { sessionID: string; text: string }): Promise<unknown>;
    get?(input: { sessionID: string }): Promise<unknown>;
  };
  tool?: {
    hook?(name: "execute.before", cb: (event: ToolEvent) => void | Promise<void>): Promise<Registration>;
    transform?(editor: (tools: { add: (tool: unknown) => void }) => void): Promise<unknown>;
  };
}

interface Options {
  enabled: boolean;
  dir: string;
  stateDir: string;
  recentDays: number;
  maxEntries: number;
  renamedWarnings: boolean;
}

interface Feed {
  source: string;
  title?: string;
  version: string;
  entries: Array<{ version: string; date: string; title: string; changes: string[]; renamed?: Record<string, string>; breaking?: boolean }>;
  file: string;
}

interface SeenRecord {
  at: number;
  sources: Record<string, string>;
}

/** Sessions kept in the seen-file before the least recently touched are dropped. */
const SEEN_LIMIT = 500;
/** Claims older than this are swept at setup. */
const CLAIM_TTL_MS = 7 * 24 * 3600 * 1000;

function expandHome(value: string): string {
  return value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
}

function readJson(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveOptions(raw: Record<string, unknown>): Options {
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  return {
    enabled: raw.enabled !== false,
    dir: expandHome(
      process.env.CHANGELOG_DIR ??
        (typeof raw.dir === "string" && raw.dir ? raw.dir : "~/.config/opencode/changelogs.d"),
    ),
    stateDir: expandHome(
      process.env.CHANGELOG_STATE_DIR ??
        (typeof raw.stateDir === "string" && raw.stateDir ? raw.stateDir : "~/.local/state/opencode/changelog"),
    ),
    recentDays: number(raw.recentDays, 7),
    maxEntries: number(raw.maxEntries, 5),
    renamedWarnings: raw.renamedWarnings !== false,
  };
}

/** `time.created` of a session row, wherever the beta envelope put it. */
function createdAt(row: unknown): number | undefined {
  const seen = new Set<unknown>();
  const walk = (value: unknown, depth: number): number | undefined => {
    if (!value || typeof value !== "object" || depth > 3 || seen.has(value)) return undefined;
    seen.add(value);
    const record = value as Record<string, unknown>;
    const time = record.time as Record<string, unknown> | undefined;
    if (time && typeof time.created === "number") return time.created;
    for (const key of ["data", "info", "session"]) {
      const found = walk(record[key], depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return walk(row, 0);
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function text(body: string) {
  return { content: body };
}

const HELP = `changelog ${VERSION} — what changed in the tools and services you use.

Tools
  changelog       { source?, since? }   the entries of every feed, or of one; only newer than since
  changelog_help  { topic? }            this text, or the detail of one topic

Detail
  help delivery   when a session is told, and what it is told
  help renamed    the warning when a call uses an old name
  help feeds      where the feeds live and who writes them

You are told on your own: this tool is for asking again, or for older entries cut from a notice.`;

const TOPICS: Record<string, string> = {
  delivery: `When: on each prompt, if a feed has entries this session has not seen — once, as a message
in the transcript that starts with ${NOTICE_MARKER}.
What: per feed, the entries newer than the version this session last saw. A session never seen before
gets the entries since the older of its creation day and the last few days (recentDays), newest first,
at most maxEntries per feed; the rest is one call away: changelog { "source": "<name>" }.`,
  renamed: `A feed may say that a name changed (a tool, a route, a path). When one of your calls — direct
or inside execute — still contains the old name, you are told the new one, once per name. The old name
may still answer as a deprecated alias: use the new one anyway.`,
  feeds: `One JSON file per source in ~/.config/opencode/changelogs.d/ (installed by each project from its
global/opencode/changelogs.d/). Only changes that alter how an agent works go there; each project's
CHANGELOG.md keeps the full history.`,
};

export default {
  id: "changelog",
  async setup(ctx: PluginContext) {
    const pluginDir = path.dirname(fileURLToPath(import.meta.url));
    const options = resolveOptions({ ...readJson(path.join(pluginDir, "config.json")), ...(ctx.options ?? {}) });
    const registrations: Registration[] = [];
    const logFile = path.join(options.stateDir, "changelog.log");
    const seenFile = path.join(options.stateDir, "seen.json");
    const claimDir = path.join(options.stateDir, "claims");

    const log = (message: string) => {
      try {
        fs.mkdirSync(options.stateDir, { recursive: true });
        fs.appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`);
      } catch {
        // Logging never breaks a prompt.
      }
    };

    if (!options.enabled) {
      log("disabled by config");
      return () => {};
    }

    // --- Feeds, re-read only when the folder changes.
    let cache: { stamp: string; feeds: Feed[]; renamed: ReturnType<typeof renamedIndex> } = {
      stamp: "\u0000",
      feeds: [],
      renamed: new Map(),
    };
    const feeds = () => {
      const stamp = folderStamp(options.dir);
      if (stamp !== cache.stamp) {
        const { feeds: valid, rejected } = loadFeeds(options.dir);
        for (const bad of rejected) log(`feed rejected: ${bad.file} — ${bad.problems.join("; ")}`);
        cache = { stamp, feeds: valid as Feed[], renamed: renamedIndex(valid) };
      }
      return cache;
    };

    // --- What each session has seen. A read failure degrades to "nothing seen".
    const readSeen = (): Record<string, SeenRecord> => {
      const raw = readJson(seenFile) as Record<string, SeenRecord>;
      return raw;
    };
    const writeSeen = (sessionID: string, sources: Record<string, string>) => {
      const seen = readSeen();
      seen[sessionID] = { at: Date.now(), sources: { ...(seen[sessionID]?.sources ?? {}), ...sources } };
      const ids = Object.keys(seen);
      if (ids.length > SEEN_LIMIT) {
        ids.sort((a, b) => (seen[a]?.at ?? 0) - (seen[b]?.at ?? 0));
        for (const id of ids.slice(0, ids.length - SEEN_LIMIT)) delete seen[id];
      }
      try {
        fs.mkdirSync(options.stateDir, { recursive: true });
        const temporary = `${seenFile}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, `${JSON.stringify(seen)}\n`);
        fs.renameSync(temporary, seenFile);
      } catch (error) {
        log(`could not record what ${sessionID} has seen: ${String(error)}`);
      }
    };

    /** True for the one instance that may deliver `key`; fails open (true) when the disk refuses. */
    const claimFile = (key: string) => path.join(claimDir, crypto.createHash("sha1").update(key).digest("hex"));
    const claim = (key: string): boolean => {
      try {
        fs.mkdirSync(claimDir, { recursive: true });
        fs.closeSync(fs.openSync(claimFile(key), "wx"));
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException)?.code !== "EEXIST";
      }
    };
    try {
      const now = Date.now();
      for (const name of fs.readdirSync(claimDir)) {
        const file = path.join(claimDir, name);
        if (now - fs.statSync(file).mtimeMs > CLAIM_TTL_MS) fs.rmSync(file, { force: true });
      }
    } catch {
      // No claims yet.
    }

    const deliver = async (sessionID: string, body: string, event?: PromptEvent): Promise<boolean> => {
      if (typeof ctx.session?.synthetic === "function") {
        try {
          await ctx.session.synthetic({ sessionID, text: body });
          return true;
        } catch (error) {
          log(`synthetic failed for ${sessionID}: ${String(error)}`);
        }
      }
      // Runtime without synthetic messages: ride on the prompt, as context-inject did.
      if (event && event.prompt && typeof event.prompt.text === "string") {
        event.prompt.text = `${body}\n\n${event.prompt.text}`;
        return true;
      }
      return false;
    };

    // --- 1) The notice, on each admitted prompt.
    if (typeof ctx.session?.hook === "function") {
      registrations.push(
        await ctx.session.hook("prompt", async (event) => {
          const sessionID = event?.sessionID;
          if (typeof sessionID !== "string" || !sessionID) return;
          try {
            const { feeds: all } = feeds();
            if (all.length === 0) return;
            const record = readSeen()[sessionID];
            const changed = all.filter((feed) => record?.sources?.[feed.source] !== feed.version);
            if (changed.length === 0) return;

            let since = day(Date.now() - options.recentDays * 86_400_000);
            if (changed.some((feed) => record?.sources?.[feed.source] === undefined)) {
              try {
                const created = createdAt(await ctx.session?.get?.({ sessionID }));
                if (created !== undefined && day(created) < since) since = day(created);
              } catch {
                // Unknown birth: the recent window alone.
              }
            }

            const blocks: string[] = [];
            const versions: Record<string, string> = {};
            for (const feed of changed) {
              const seenVersion = record?.sources?.[feed.source];
              // A seen version NEWER than the feed means the feed went back (reinstall of an older
              // copy): nothing to tell, just follow it.
              if (seenVersion && compareVersions(seenVersion, feed.version) > 0) {
                versions[feed.source] = feed.version;
                continue;
              }
              const { shown, hidden } = pendingEntries(feed, { seenVersion, sinceDate: since, max: options.maxEntries });
              if (shown.length > 0) blocks.push(formatFeedBlock(feed, shown, hidden));
              versions[feed.source] = feed.version;
            }

            if (blocks.length > 0) {
              const key = `notice:${sessionID}:${Object.entries(versions).sort().map(([s, v]) => `${s}@${v}`).join(",")}`;
              if (!claim(key)) return; // another instance is delivering this very notice
              if (!(await deliver(sessionID, formatNotice(blocks), event))) {
                fs.rmSync(claimFile(key), { force: true }); // free the claim, so the next prompt retries
                log(`notice for ${sessionID} could not be delivered; it will be tried again`);
                return;
              }
              log(`notice delivered to ${sessionID}: ${Object.entries(versions).map(([s, v]) => `${s}@${v}`).join(" ")}`);
            }
            writeSeen(sessionID, versions);
          } catch (error) {
            log(`prompt hook failed for ${sessionID}: ${String(error)}`);
          }
        }),
      );
    }

    // --- 2) The old name, caught where it is used.
    if (options.renamedWarnings && typeof ctx.tool?.hook === "function") {
      registrations.push(
        await ctx.tool.hook("execute.before", async (event) => {
          const sessionID = event?.sessionID;
          if (!sessionID || event.tool === "changelog" || event.tool === "changelog_help") return;
          try {
            const { renamed } = feeds();
            if (renamed.size === 0) return;
            let haystack = String(event.tool ?? "");
            try {
              haystack += `\n${JSON.stringify(event.input ?? {}).slice(0, 200_000)}`;
            } catch {
              // Unserializable input: the tool name alone.
            }
            for (const hit of findOldNames(haystack, renamed)) {
              const key = `renamed:${sessionID}:${hit.from}`;
              if (!claim(key)) continue;
              const body =
                `${NOTICE_MARKER} \`${hit.from}\` was renamed to \`${hit.to}\` (${hit.source} ${hit.version}). ` +
                "This call used the old name; if it still answered, it was a deprecated alias. Use the new name from now on.";
              if (await deliver(sessionID, body)) log(`renamed warning to ${sessionID}: ${hit.from} -> ${hit.to}`);
              else fs.rmSync(claimFile(key), { force: true });
            }
          } catch (error) {
            log(`tool hook failed: ${String(error)}`);
          }
        }),
      );
    }

    // --- 3) Asking on purpose.
    if (typeof ctx.tool?.transform === "function") {
      await ctx.tool.transform((tools) => {
        tools.add({
          name: "changelog",
          description: "What changed in the tools and services you use. Run changelog_help for details.",
          input: {
            type: "object",
            properties: {
              source: { type: "string", description: "One feed (e.g. jarvis, core-brain). Omit for all." },
              since: { type: "string", description: "Only entries newer than this version (YYYY-MM-DD.N)." },
            },
          },
          execute: async (input: { source?: string; since?: string }) => {
            const { feeds: all } = feeds();
            const chosen = input?.source ? all.filter((f) => f.source === input.source) : all;
            if (chosen.length === 0) {
              return text(input?.source
                ? `no feed called "${input.source}" — feeds: ${all.map((f) => f.source).join(", ") || "none"}`
                : "no feeds installed");
            }
            return text(
              chosen
                .map((feed) => {
                  const entries = input?.since
                    ? feed.entries.filter((e) => compareVersions(e.version, input.since) > 0)
                    : feed.entries;
                  return `${feed.source} — now at ${feed.version}\n${entries.length ? entries.map(formatEntry).join("\n") : "(nothing newer)"}`;
                })
                .join("\n\n"),
            );
          },
        });
        tools.add({
          name: "changelog_help",
          description: "How the changelog works. Run it alone or with a topic.",
          input: {
            type: "object",
            properties: { topic: { type: "string", description: "delivery · renamed · feeds" } },
          },
          execute: async (input: { topic?: string }) => {
            const topic = String(input?.topic ?? "").trim();
            if (!topic) return text(HELP);
            return text(TOPICS[topic] ?? `${HELP}\n\n(no topic called "${topic}")`);
          },
        });
      });
    }

    log(`ready (dir=${options.dir} feeds=${feeds().feeds.map((f) => `${f.source}@${f.version}`).join(",") || "none"} recentDays=${options.recentDays} maxEntries=${options.maxEntries})`);
    return async () => {
      for (const registration of registrations) await registration.dispose();
    };
  },
};
