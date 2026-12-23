// index.ts — core-brain, OpenCode V2 plugin server entry (spec §7, §8).
//
// Registers exactly these things:
//   - ONE tool, `core_memory`, which is the only path by which an agent reads
//     or writes memory (who / store / recall — spec §7.2). It is registered
//     FIRST-CLASS (`codemode: false`): the model calls it directly, without
//     writing JavaScript (USER, 2026-11-29 — see the note at the registration);
//   - THREE session hooks implementing the AUTOMATIC layer (Fatia 2,
//     test/CONTRACT.md §9):
//       * `context`    (A1) — injects the memory block into the model's system
//         context. OPT-IN and OFF by default (`inject: true` in the agent row);
//       * `prompt`     (A2) — learns from the USER prompt text. READ-ONLY: it
//         never mutates `event.prompt`;
//       * `compaction` (A3) — carries the block into the checkpoint transcript
//         and learns from the discarded messages. It NEVER writes `event.result`.
//     A4 (the closing ritual / session end) is UNKNOWN — the closed session-hook
//     list has no session-end member, so no hook is registered for it (plan D5).
//
// Injection NEVER travels through `prompt.text`: it only pushes into the context
// event's `system[]`, guarded by `Array.isArray(event?.system)`. The opt-in gate
// runs BEFORE any recall (plan §2.1 D2), so a non-opted-in agent pays no read
// cost; the `inject` flag is resolved by the engine (`Engine.resolvePolicy`),
// never supplied by the caller.
//
// Identity (spec §7.1): the agent name is NEVER a tool input field. It is read
// from the trusted session (`ctx.session.get({ sessionID })`, using the same
// defensive envelope handling as context-inject's `resolveSessionAgent`) and
// handed to the engine as trusted identity. The tool's JSON schema has no
// identity field and sets `additionalProperties: false`, so a caller cannot
// even send one.
//
// Module shape (deliberate, same rationale as todo-list/context-inject): the
// default export is a PLAIN OBJECT `{ id, setup }` and NO runtime package is
// imported — the V2 loader validates only the module shape, and a runtime
// import could resolve up to a stale V1 package and fail every load. The ctx
// surface actually used is declared structurally below, and every failure is
// contained so a broken setup can never break an existing agent's session.
//
// Sources: https://opencode.ai/v2/docs/build/plugins — tool transform
// (`ctx.tool.transform`) and the session hooks (`ctx.session.hook`,
// `ctx.session.get`); mirrored from this repo's `todo-list/index.ts`
// (tool registration, session-id resolution, the `system.push` guard) and
// `context-inject/index.ts` (prompt hook, agent resolution through the beta
// envelope).

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { InvalidConfigurationError, createEngine, isAgreedHit } from "./store.ts";
import { appendMemoryCase, memoryCasePath } from "./memory-cases.ts";
import { createRemoteEngine, serviceUrl } from "./remote-engine.ts";
import type { CoreMemoryRequest, Engine, NamespaceTarget, RecallMode } from "./types.ts";

// ---------------------------------------------------------------------------
// Structural slice of the V2 plugin context actually used.
// ---------------------------------------------------------------------------

interface Registration {
  dispose(): void | Promise<void>;
}

interface ToolInfoLike {
  name: string;
  description: string;
  input: Record<string, unknown>;
  execute(input: unknown, tool?: unknown): Promise<{ content: string }>;
}

interface ToolEditorLike {
  add(tool: ToolInfoLike): void;
}

type SessionHookName = "prompt" | "context" | "compaction";

interface SessionHookEvent {
  readonly sessionID?: unknown;
  /** Admission prompt (A2) — read to learn, deliberately never mutated. */
  readonly prompt?: unknown;
  /** Injection target (A1/A3) — the ONLY channel; pushed only when an array. */
  readonly system?: unknown;
  /** Discarded transcript (A3) — `{ role, content, parts? }[]`. */
  readonly messages?: unknown;
  /** Host compaction summary (A3) — deliberately never written by us. */
  readonly result?: unknown;
}

interface CoreBrainPluginContext {
  location?: {
    directory?: string | null;
    project?: { directory?: string | null } | null;
  };
  /** Plugin options from the object form in opencode.json(c) (ctx.options). */
  options?: Record<string, unknown>;
  tool?: {
    transform(
      callback: (editor: ToolEditorLike) => void,
    ): Promise<Registration>;
  };
  session?: {
    hook(
      name: SessionHookName,
      callback: (event: SessionHookEvent) => void | Promise<void>,
    ): Promise<Registration>;
    // "Read a session" (V2 plugin docs). The result shape is handled
    // defensively: the beta envelope may nest the payload under `data`.
    get?(input: { sessionID: string }): Promise<unknown>;
  };
}

// ---------------------------------------------------------------------------
// Shared vocabulary.
// ---------------------------------------------------------------------------

const LOG_TAG = "[core-brain]";

type CoreMemoryOp =
  | "who"
  | "store"
  | "recall"
  | "forget"
  | "feedback"
  | "episode"
  | "timeline"
  | "dream";
const OPS: readonly CoreMemoryOp[] = [
  "who",
  "store",
  "recall",
  "forget",
  "feedback",
  "episode",
  "timeline",
  "dream",
  "admin",
];

/**
 * The admin actions an AGENT may call through the tool (USER, 2026-11-20): the dream's review queue
 * and its analysis tables. Everything else `admin` can do — purge, import, export, reindex — stays
 * engine-only: maintenance that rewrites the store is not a tool an agent reaches for mid-session.
 */
const AGENT_ADMIN_ACTIONS: readonly string[] = ["dreams", "dream-memories", "dream-memory"];

const DEBUG_ENV = "CORE_BRAIN_DEBUG";
const HOME_ENV = "CORE_BRAIN_HOME";
const DEFAULT_DATA_DIR_NAME = ".config/core-brain";

// ---------------------------------------------------------------------------
// Session id resolution (mirrors todo-list): the tool's second argument shape
// is not documented, so resolve it defensively — direct field, then common
// nested carriers, then the last session seen by the prompt hook (which fires
// before tool execution within the same round).
// ---------------------------------------------------------------------------

let activeSessionID: string | null = null;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** Keeps only the string members of an array field; `undefined` when absent. */
function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item): item is string => typeof item === "string");
  return strings;
}

function resolveSessionID(toolArg: unknown): string | null {
  const top = asRecord(toolArg);
  if (top) {
    for (const key of ["sessionID", "sessionId"]) {
      const direct = top[key];
      if (typeof direct === "string" && direct) return direct;
    }
    for (const carrier of [
      "context",
      "ctx",
      "data",
      "call",
      "toolCall",
      "info",
      "session",
    ]) {
      const nested = asRecord(top[carrier]);
      if (!nested) continue;
      for (const key of ["sessionID", "sessionId"]) {
        const value = nested[key];
        if (typeof value === "string" && value) return value;
      }
    }
  }
  return activeSessionID;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Resolves a session's agent through `ctx.session.get` ("read a session").
 * Defensive about the beta response envelope; any failure returns null so the
 * caller degrades to a clear ERROR and never breaks the session (spec §7.1).
 */
async function resolveSessionAgent(
  ctx: CoreBrainPluginContext,
  sessionID: string,
): Promise<string | null> {
  const get = ctx.session?.get;
  if (typeof get !== "function") return null;
  const pick = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return null;
    const agent = (value as { agent?: unknown }).agent;
    return typeof agent === "string" && agent ? agent : null;
  };
  try {
    const result = await get.call(ctx.session, { sessionID });
    return pick(result) ?? pick((result as { data?: unknown } | null)?.data);
  } catch (error) {
    console.error(
      `${LOG_TAG} session-get failed for session ${sessionID}: ${describeError(error)}`,
    );
    return null;
  }
}

/** Data root: `options.home` > `CORE_BRAIN_HOME` > `~/.config/core-brain` (spec Q4). */
function resolveDataRoot(ctx: CoreBrainPluginContext): string {
  const option = ctx.options?.home;
  if (typeof option === "string" && option.trim()) {
    const value = option.trim();
    return value.startsWith("~") ? path.join(os.homedir(), value.slice(1)) : value;
  }
  const envHome = process.env[HOME_ENV];
  if (typeof envHome === "string" && envHome) return envHome;
  return path.join(os.homedir(), DEFAULT_DATA_DIR_NAME);
}

/** `options.configPath` (absolute or `~`) wins; the engine has its own chain. */
function resolveOptionConfigPath(
  ctx: CoreBrainPluginContext,
): string | undefined {
  const option = ctx.options?.configPath;
  if (typeof option !== "string" || !option.trim()) return undefined;
  const value = option.trim();
  return value.startsWith("~") ? path.join(os.homedir(), value.slice(1)) : value;
}

// ---------------------------------------------------------------------------
// The single tool: `core_memory` (spec §7.2).
// ---------------------------------------------------------------------------

// House rule (USER, 2026-12-13): the listing carries a SHORT description; the detail lives behind
// `core_memory { op: "help", topic? }`. Help is an OP of this tool, not a second tool, because a
// direct (`codemode: false`) tool costs its schema in every request — a help tool would too.

const TOOL_DESCRIPTION =
  "Read and write this agent's memory; identity comes from the session. store refuses text " +
  "past memoryMaxChars (config) — summarise and resend. Run core_memory {op:\"help\"} for details.";

/** The pointer every refusal ends with, so an agent that never read help can still recover. */
function helpPointer(topic?: string): string {
  return topic
    ? ` — core_memory {op:"help", topic:"${topic}"}`
    : ` — core_memory {op:"help"}`;
}

const HELP_USAGE = `core_memory — this agent's memory: per-agent isolated spaces plus an optional shared global space.

Ops (field \`op\`)
  who       report this agent's configured policy (private, hasGlobalAccess, dataDir)
  store     persist \`text\` into \`target\` (self | global)
  recall    search the spaces this agent may read
  forget    retire a record without deleting it (by \`id\` or \`query\`)
  feedback  record whether a readable record was useful (\`id\`, \`useful\`)
  episode   append one dated episodic record (\`summary\`)
  timeline  read the episodic diary
  dream     list undreamed episodes, or turn episodes into memories
  admin     the dream's review queue (dreams | dream-memories | dream-memory)
  help      this text, or { op: "help", topic } for the detail of one topic

Topics: who · store · recall · forget · feedback · episode · timeline · dream · admin · identity · spaces

ONE RULE SHAPES WHAT FITS: a memory's text has a ceiling — \`memoryMaxChars\` in the config (650 by
default) — and \`store\` refuses past it, naming the number. Help never reads or writes memory.`;

const HELP_TOPICS: Record<string, string> = {
  who: `who {}

Report the calling agent's configured policy: private, hasGlobalAccess, dataDir. Takes no other field.`,
  store: `store { text, target?, meta? }

Persist \`text\` into \`target\`.
- text: the memory text to persist (non-empty).
- target: 'self' (default), 'global' only when this agent has global access, or 'agent:<name>' —
  writing into another agent's space is always refused.
- meta: optional metadata stored verbatim with the record.

ONE RULE SHAPES WHAT FITS: a memory's text has a ceiling — \`memoryMaxChars\` in the config (650 by
default) — and \`store\` refuses past it, naming the number; summarise and send again. Write to that
ceiling: keep the limit in mind as the config sets it, never as a number you remember.`,
  recall: `recall { query?, limit?, from? }

Search the spaces this agent may read (its own space always, the global space when it has global
access, another agent's space only while that agent is public) with a hybrid BM25 + vector search
fused by RRF, and report which spaces were scanned and the ranking mode used. The optional
cross-encoder reranker is OFF by default and is switched on with CORE_BRAIN_RERANKER=ms-marco (or by
injecting a reranker).
- query: optional text to rank stored records against (hybrid BM25 + vector search fused by RRF).
  Omit to list the most recently updated records.
- limit: maximum number of results (default 5).
- from: which space to read — 'self', 'global' or 'agent:<name>'. Omitted = every space this agent
  is allowed to read.`,
  forget: `forget { id? | query?, target? }

Retire a record without deleting it (by 'id' or by 'query') — one of the two is required.
- id: optional exact record id to retire.
- query: retire every record whose cosine to this text is at/above the match threshold (omit when
  using 'id').
- target: which space to retire from — 'self' (default) or 'global' (requires global access).`,
  feedback: `feedback { id, useful }

Record whether a readable record was useful, which feeds the ranking tie-break.
- id: the record id (required, non-empty).
- useful: true = useful, false = not useful (required boolean).
A record outside the spaces this agent may read is refused as not readable.`,
  episode: `episode { summary, tags?, sessionId?, target? }

Append one dated episodic record (\`summary\`) to this agent's own space, or to the shared global
space when it has global access, with the owner taken from the session.
- summary: the narrative — what happened (non-empty).
- tags: optional tags stored with the episode.
- sessionId: optional session id to record with the episode.
- target: where to write the episode — 'self' (default) or 'global' (requires global access;
  'agent:<name>' is not accepted).`,
  timeline: `timeline { query?, since?, until?, tags?, limit?, from? }

Read the episodic diary over the same spaces recall may read, most-recent-first when no \`query\` is
given and ranked by meaning by the same hybrid search when one is.
- query: optional text to rank episodes by meaning (same hybrid search; omit for most-recent-first).
- since / until: optional ISO timestamps — keep episodes at/after, at/before them.
- tags: filter episodes by any of them.
- limit: maximum number of episodes.
- from: which space to read — 'self', 'global' or 'agent:<name>'. Omitted = every space this agent
  is allowed to read.`,
  dream: `dream { episodeIds?, memories?, force? }

With no payload, list the episodes never dreamed (no \`dreamedAt\`); with \`episodeIds\` and
\`memories\`, run the dream pass (episodes become memories). A conclusion that is already an ACTIVE
memory of this agent is REINFORCED, never duplicated — the original stays and gains this dream.
- episodeIds: the episodes to dream. Omit it together with 'memories' to only list the episodes that
  were never dreamed.
- memories: [{ text, meta? }] — the memories to write from those episodes. Each one is a sentence
  that must stay true tomorrow; a duplicate REINFORCES the memory that already says it. Every entry
  needs a non-empty 'text'. The memoryMaxChars ceiling applies to each.
- force: bypass the daily limit (deliberate manual run only; the scheduled path never sets it).`,
  admin: `admin { action, args? }

Through the tool, admin is the dream's review queue and its tables only:
- action 'dreams' (the passes, newest first) — args: { limit? }.
- action 'dream-memories' (the pairs the dream joined, waiting for a verdict) — args:
  { status?: 'pending'|'processed'|'skipped'|'all', limit? }.
- action 'dream-memory' (settle one row) — args: { id, mergedText, mergedMemoryId? } for ONE pair,
  { survivorId, mergedText, mergedMemoryId? } for the whole group, or either with { skipped: true }.
Any other maintenance action (purge, import, export, reindex) is refused here — it is engine-only.`,
  identity: `identity

The calling agent's identity is taken from the running session — it is NOT an input field and
cannot be supplied or impersonated. The schema has no identity field (additionalProperties: false),
and any identity-looking field is dropped, never forwarded.`,
  spaces: `spaces

Per-agent isolated namespaces plus an optional shared global space.
- An agent always reads and writes its own space ('self').
- The global space is readable and writable only when the agent has global access (see op who).
- Another agent's space ('agent:<name>') is readable only while that agent is public (not private),
  and is never writable.`,
};

/** Help text: usage with no topic, the topic's detail, or usage + a note for an unknown topic. */
function helpText(topic: unknown): string {
  const t = typeof topic === "string" ? topic.trim() : "";
  if (t === "") return HELP_USAGE;
  return HELP_TOPICS[t] ?? `${HELP_USAGE}\n\n(no topic called "${t}")`;
}

const TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  // Deliberately NO identity field (spec §7.1): the calling agent is resolved
  // from the session, never supplied by the caller. `additionalProperties:
  // false` makes that a schema-level guarantee, not just a convention.
  properties: {
    op: {
      type: "string",
      enum: [...OPS, "help"],
      description: "The operation; op \"help\" explains each one.",
    },
    topic: { type: "string", description: "help: an op name, identity or spaces." },
    id: { type: "string", description: "feedback (required) / forget: record id." },
    useful: { type: "boolean", description: "feedback: was it useful (required)." },
    text: { type: "string", description: "store: the memory text (non-empty)." },
    target: { type: "string", description: "store/forget/episode: 'self' (default) or 'global'." },
    meta: { type: "object", description: "store: metadata kept verbatim." },
    query: { type: "string", description: "recall/timeline: rank by it; forget: match it." },
    limit: { type: "integer", description: "recall/timeline: max results." },
    from: { type: "string", description: "recall/timeline: 'self', 'global' or 'agent:<name>'." },
    summary: { type: "string", description: "episode: what happened (non-empty)." },
    sessionId: { type: "string", description: "episode: optional session id." },
    episodeIds: {
      type: "array",
      items: { type: "string" },
      description: "dream: episodes to dream; omit with memories to list.",
    },
    force: { type: "boolean", description: "dream: bypass the daily limit (manual only)." },
    memories: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          meta: { type: "object" },
        },
        required: ["text"],
      },
      description: "dream: memories to write; a duplicate reinforces.",
    },
    tags: { type: "array", items: { type: "string" }, description: "episode: tags; timeline: filter." },
    since: { type: "string", description: "timeline: ISO lower bound." },
    until: { type: "string", description: "timeline: ISO upper bound." },
    action: { type: "string", description: "admin: dreams | dream-memories | dream-memory." },
    args: { type: "object", description: "admin: the action's arguments." },
  },
  required: ["op"],
  additionalProperties: false,
};

type RequestParse =
  | { ok: true; request: CoreMemoryRequest }
  | { ok: false; error: string };

/**
 * Validates the tool input and maps it to an engine request. Only the §7.2
 * fields survive; anything else (notably any identity-looking field) is
 * dropped, never forwarded.
 */
function buildRequest(input: unknown): RequestParse {
  const record = asRecord(input);
  if (!record) {
    return { ok: false, error: `core_memory expects an object with an 'op' field.${helpPointer()}` };
  }
  const op = record.op;
  if (typeof op !== "string" || !OPS.includes(op as CoreMemoryOp)) {
    return {
      ok: false,
      error:
        `unknown op ${JSON.stringify(record.op)}; expected one of: ${[...OPS, "help"].join(", ")}.` +
        helpPointer(),
    };
  }
  if (op === "who") return { ok: true, request: { op: "who" } };

  // `admin` through the tool is the dream's queue and its tables only (see AGENT_ADMIN_ACTIONS):
  // the gate lives HERE, beside the validation, so no caller can reach maintenance by accident.
  if (op === "admin") {
    const action = record.action;
    if (typeof action !== "string" || !AGENT_ADMIN_ACTIONS.includes(action)) {
      return {
        ok: false,
        error:
          `admin action ${JSON.stringify(record.action)} is not available through the tool ` +
          `(expected one of: ${AGENT_ADMIN_ACTIONS.join(", ")}); other maintenance is engine-only.` +
          helpPointer("admin"),
      };
    }
    const args = asRecord(record.args) ?? undefined;
    return {
      ok: true,
      request: {
        op: "admin",
        action: action as Extract<CoreMemoryRequest, { op: "admin" }>["action"],
        ...(args ? { args } : {}),
      },
    };
  }

  if (op === "store") {
    const text = record.text;
    if (typeof text !== "string" || text.trim() === "") {
      return { ok: false, error: `store requires a non-empty string 'text'.${helpPointer("store")}` };
    }
    const target =
      typeof record.target === "string" && record.target.trim()
        ? (record.target.trim() as NamespaceTarget)
        : undefined;
    const meta = asRecord(record.meta) ?? undefined;
    return {
      ok: true,
      request: {
        op: "store",
        text,
        ...(target ? { target } : {}),
        ...(meta ? { meta } : {}),
      },
    };
  }

  if (op === "forget") {
    const id =
      typeof record.id === "string" && record.id.trim()
        ? record.id.trim()
        : undefined;
    const q =
      typeof record.query === "string" && record.query.trim()
        ? record.query.trim()
        : undefined;
    if (!id && !q) {
      return { ok: false, error: `forget requires 'id' or 'query'.${helpPointer("forget")}` };
    }
    const t =
      typeof record.target === "string" && record.target.trim()
        ? record.target.trim()
        : undefined;
    if (t !== undefined && t !== "self" && t !== "global") {
      return { ok: false, error: `forget 'target' must be 'self' or 'global'.${helpPointer("forget")}` };
    }
    return {
      ok: true,
      request: {
        op: "forget",
        ...(id ? { id } : {}),
        ...(q ? { query: q } : {}),
        ...(t ? { target: t as "self" | "global" } : {}),
      },
    };
  }

  if (op === "feedback") {
    const id =
      typeof record.id === "string" && record.id.trim()
        ? record.id.trim()
        : undefined;
    if (!id) {
      return {
        ok: false,
        error: `feedback requires a non-empty string 'id'.${helpPointer("feedback")}`,
      };
    }
    if (typeof record.useful !== "boolean") {
      return { ok: false, error: `feedback requires a boolean 'useful'.${helpPointer("feedback")}` };
    }
    return { ok: true, request: { op: "feedback", id, useful: record.useful } };
  }

  if (op === "episode") {
    const summary = record.summary;
    if (typeof summary !== "string" || summary.trim() === "") {
      return { ok: false, error: `episode requires a non-empty string 'summary'.${helpPointer("episode")}` };
    }
    const tags = asStringArray(record.tags);
    const sessionId =
      typeof record.sessionId === "string" && record.sessionId.trim()
        ? record.sessionId.trim()
        : undefined;
    const t =
      typeof record.target === "string" && record.target.trim()
        ? record.target.trim()
        : undefined;
    if (t !== undefined && t !== "self" && t !== "global") {
      return { ok: false, error: `episode 'target' must be 'self' or 'global'.${helpPointer("episode")}` };
    }
    return {
      ok: true,
      request: {
        op: "episode",
        summary,
        ...(tags !== undefined ? { tags } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(t ? { target: t as "self" | "global" } : {}),
      },
    };
  }

  if (op === "timeline") {
    const tlQuery =
      typeof record.query === "string" && record.query.trim() !== ""
        ? record.query
        : undefined;
    const tlLimit =
      typeof record.limit === "number" &&
      Number.isInteger(record.limit) &&
      record.limit > 0
        ? record.limit
        : undefined;
    const tlFrom =
      typeof record.from === "string" && record.from.trim()
        ? (record.from.trim() as NamespaceTarget)
        : undefined;
    const since =
      typeof record.since === "string" && record.since.trim()
        ? record.since.trim()
        : undefined;
    const until =
      typeof record.until === "string" && record.until.trim()
        ? record.until.trim()
        : undefined;
    const tags = asStringArray(record.tags);
    return {
      ok: true,
      request: {
        op: "timeline",
        ...(tlQuery !== undefined ? { query: tlQuery } : {}),
        ...(since ? { since } : {}),
        ...(until ? { until } : {}),
        ...(tags !== undefined && tags.length > 0 ? { tags } : {}),
        ...(tlLimit !== undefined ? { limit: tlLimit } : {}),
        ...(tlFrom ? { from: tlFrom } : {}),
      },
    };
  }

  if (op === "dream") {
    const episodeIds = asStringArray(record.episodeIds);
    const raw = Array.isArray(record.memories) ? record.memories : undefined;
    const memories = raw?.map((entry) => {
      const row = entry as { text?: unknown; meta?: unknown };
      return {
        text: typeof row.text === "string" ? row.text : "",
        ...(row.meta && typeof row.meta === "object"
          ? { meta: row.meta as Record<string, unknown> }
          : {}),
      };
    });
    if (memories !== undefined && memories.some((memory) => memory.text.trim() === "")) {
      return { ok: false, error: `dream: every entry in 'memories' needs a non-empty 'text'.${helpPointer("dream")}` };
    }
    return {
      ok: true,
      request: {
        op: "dream",
        ...(episodeIds !== undefined && episodeIds.length > 0 ? { episodeIds } : {}),
        ...(memories !== undefined && memories.length > 0 ? { memories } : {}),
        ...(record.force === true ? { force: true } : {}),
      },
    };
  }

  const query =
    typeof record.query === "string" && record.query.trim() !== ""
      ? record.query
      : undefined;
  const limit =
    typeof record.limit === "number" &&
    Number.isInteger(record.limit) &&
    record.limit > 0
      ? record.limit
      : undefined;
  const from =
    typeof record.from === "string" && record.from.trim()
      ? (record.from.trim() as NamespaceTarget)
      : undefined;
  return {
    ok: true,
    request: {
      op: "recall",
      ...(query !== undefined ? { query } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(from ? { from } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Automatic layer (Fatia 2, test/CONTRACT.md §9): pure, I/O-free helpers.
// Kept in this module (the ORACLE's brief names `index.ts` as the only allowed
// file); they take/return plain values so the logic stays testable.
// ---------------------------------------------------------------------------

/**
 * Stable marker carried by every injected block (plan §2.1 D4): it makes the
 * injected text auditable and dedupes a carry when the live system context
 * already holds the block.
 */
const INJECT_MARKER = "core-brain:auto:v1";

/**
 * The last USER text seen in each session (USER, 2026-11-19): what the automatic block is
 * searched by, and the context a memory is filed with in the training set. Module scope
 * because both the tool hook and the prompt hook read it. Empty at session start — no prompt,
 * no history, no speech — which is why the first block is chosen by strength.
 */
const LAST_PROMPTS = new Map<string, string>();

/**
 * The block each session's current turn already received (2026-12-10). The host fires `context`
 * once per MODEL STEP, not once per USER turn, and hands every step a freshly rebuilt `system[]`
 * (measured: one turn, 7 steps, 7 identical recalls). The block depends only on the query, so a
 * step whose query matches the cached one carries the cached block instead of recalling again.
 */
const TURN_BLOCKS = new Map<string, { query: string; records: InjectedRecord[]; block: string }>();

/**
 * The prompt each session opened with (USER, 2026-12-10). A new session has no context yet, so its
 * first turn is NOT searched by that prompt: it gets the strongest global records plus the
 * strongest records of the agent (the store's ranking). Only a later, different prompt makes the
 * block follow the subject.
 */
const OPENING_PROMPTS = new Map<string, string>();

/** What the block is searched by: "" (the ranking) for the opening turn, the prompt afterwards. */
function blockQuery(sessionID: string): string {
  const prompt = LAST_PROMPTS.get(sessionID) ?? "";
  if (prompt === "") return "";
  const opening = OPENING_PROMPTS.get(sessionID);
  if (opening === undefined) {
    OPENING_PROMPTS.set(sessionID, prompt);
    return "";
  }
  return prompt === opening ? "" : prompt;
}

/**
 * Cues that mark a statement as durable (plan §3.2 / D3: no junk memory).
 *
 * One list, two languages: the English cues came first, and the Portuguese ones
 * were added because the USER states his rules in Portuguese and the gate was
 * dropping every one of them silently (2026-11-19). Adding a cue is adding an
 * entry here — no other edit.
 */
const DURABLE_CUES = [
  // English
  "always",
  "never",
  "prefer",
  "remember",
  "convention",
  "standard",
  "rule",
  "decided",
  // Portuguese (accents and their ASCII spellings, since the USER types both)
  "nunca",
  "jamais",
  "sempre",
  "prefiro",
  "prefere",
  "lembra",
  "lembre",
  "regra",
  "regras",
  "convenção",
  "convencao",
  "padrão",
  "padrao",
  "decidi",
  "decidimos",
  "proibido",
  "obrigatório",
  "obrigatorio",
  "a partir de agora",
];

const DURABLE_CUE = new RegExp(`\\b(?:${DURABLE_CUES.join("|")})\\b`, "i");

/** Cues that make a durable statement a convention rather than a personal preference. */
const CONVENTION_CUE =
  /\b(?:convention|standard|rule|convenção|convencao|padrão|padrao|regra|regras|proibido|obrigatório|obrigatorio)\b/i;

/**
 * A voice transcript pasted as a prompt (`[msg 4240] Transcrição automática ...`, 2026-12-10):
 * it is the raw words of the USER, never a distilled claim, so it is never stored as-is.
 */
const TRANSCRIPT_MARK = /^\[msg \d+\]|transcri[cç][aã]o autom[aá]tica/i;

/** Below this many words a sentence is a dialogue fragment ("e sempre assim"), not a claim. */
const MIN_LEARNING_WORDS = 4;

/** A sentence that states something durable: a cue, enough words, and not a question. */
function isDurableClaim(sentence: string): boolean {
  if (sentence.split(/\s+/).length < MIN_LEARNING_WORDS) return false;
  if (sentence.endsWith("?")) return false;
  return DURABLE_CUE.test(sentence);
}

/**
 * Extracts the durable statements from a USER prompt / a discarded message.
 * Read-only (it never mutates its input) and empty on ordinary chatter
 * (plan §7.1). Only the sentences that carry a durable claim are kept — never
 * the whole prompt, never a raw transcript (2026-12-10); the dedupe key is
 * `text + origin` (plan D7).
 */
function extractLearnings(userText: string): string[] {
  const text = userText.trim();
  if (text.length === 0 || TRANSCRIPT_MARK.test(text)) return [];
  const sentences = text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(isDurableClaim);
  return [...new Set(sentences)];
}

/** The kind (`meta.type`) of a learned statement: a convention, or the USER's preference. */
function learningKind(text: string): string {
  return CONVENTION_CUE.test(text) ? "convention" : "preference";
}

/** The recalled record texts, read defensively from a recall result. */
function recalledTexts(result: unknown): string[] {
  const results = (result as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const texts: string[] = [];
  for (const hit of results) {
    const text = (hit as { text?: unknown } | null)?.text;
    if (typeof text === "string" && text.trim()) texts.push(text);
  }
  return texts;
}

/** One memory the automatic block carried, with what the injection log has to name. */
interface InjectedRecord {
  id: string;
  text: string;
  scope: "global" | "agent";
  kind: string;
  score: number | null;
}

/**
 * The recalled records, read defensively from a recall result.
 *
 * <p>`fallbackScope` labels a hit that does not say where it came from: the block asks the global
 * and the agent space separately, so the caller already knows which half produced the hit.
 * `agreedOnly` (a searched block) keeps only the hits both legs agreed on (`isAgreedHit`), so a
 * query that matches nothing carries nothing instead of the leg's filler.
 */
function recalledRecords(
  result: unknown,
  fallbackScope: "global" | "agent",
  agreedOnly: boolean,
): InjectedRecord[] {
  const { results, mode } = (result ?? {}) as { results?: unknown; mode?: RecallMode };
  if (!Array.isArray(results)) return [];
  const records: InjectedRecord[] = [];
  for (const hit of results) {
    const record = hit as {
      id?: unknown;
      text?: unknown;
      scope?: unknown;
      score?: unknown;
      meta?: unknown;
      legs?: { bm25: number | null; vector: number | null };
    } | null;
    const text = record?.text;
    if (typeof text !== "string" || !text.trim()) continue;
    if (agreedOnly && !isAgreedHit(record?.legs, mode ?? "hybrid")) continue;
    const scope =
      record?.scope === "global" || record?.scope === "agent" ? record.scope : fallbackScope;
    const meta = record?.meta as { type?: unknown } | null;
    records.push({
      id: typeof record?.id === "string" ? record.id : "?",
      text,
      scope,
      kind: typeof meta?.type === "string" ? meta.type : "—",
      score: typeof record?.score === "number" ? record.score : null,
    });
  }
  return records;
}

/** Reads a message's text from `content` (string) and/or `parts[].text`. */
function messageTexts(messages: unknown): string[] {
  if (!Array.isArray(messages)) return [];
  const texts: string[] = [];
  for (const message of messages) {
    const record = asRecord(message);
    if (!record) continue;
    const content = record.content;
    if (typeof content === "string" && content.trim()) texts.push(content);
    const parts = record.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        const text = (part as { text?: unknown } | null)?.text;
        if (typeof text === "string" && text.trim()) texts.push(text);
      }
    }
  }
  return texts;
}

/** Composes the injected block: the stable marker plus the recalled records. */
function composeContextBlock(texts: string[], agentName: string): string {
  const header = `[${INJECT_MARKER}] automatic memory context for ${agentName}:`;
  if (texts.length === 0) return header;
  return `${header}\n${texts.map((text) => `- ${text}`).join("\n")}`;
}


/**
 * Timing that SURVIVES the host (USER, 2026-11-20): `console.log` from a plugin is not always
 * visible in the OpenCode log, so the same line goes to `<data root>/logs/timing.log` — proof the
 * block cost can be read after a compaction without a debugger.
 */
function logTiming(line: string): void {
  const root = process.env.CORE_BRAIN_HOME ?? `${os.homedir()}/.config/core-brain`;
  const text = `${new Date().toISOString()} ${line}`;
  console.log(`[core-brain][timing] ${line}`);
  try {
    fs.mkdirSync(`${root}/logs`, { recursive: true });
    fs.appendFileSync(`${root}/logs/timing.log`, `${text}\n`);
  } catch {
    /* the log is a convenience, never a reason to fail a hook */
  }
}

/**
 * Records one injection when the switch is on (USER, 2026-12-03): one line per memory — scope, kind,
 * id, score, a short preview — under a header that also names the empty case, so a session that
 * received nothing is as visible as one that received a full block.
 */
function logInjection(
  sessionID: string,
  agentName: string,
  hook: string,
  records: InjectedRecord[],
  note?: string,
  query?: string,
): void {
  const stamp = new Date().toISOString();
  const lines = [
    `${stamp} inject session=${sessionID} agent=${agentName} hook=${hook} ` +
      `memories=${records.length}${note ? ` note=${note}` : ""} ${queryField(query)}`,
  ];
  records.forEach((record, index) => {
    const preview = record.text.replace(/\s+/g, " ").slice(0, 120);
    lines.push(
      `${stamp} memory session=${sessionID} agent=${agentName} hook=${hook} ` +
        `position=${index + 1} scope=${record.scope} kind=${record.kind} ` +
        `id=${record.id} score=${record.score ?? "?"} text="${preview}"`,
    );
  });
  appendInjectionLog(lines);
}

/**
 * Records a later step of the same turn (2026-12-10): the host fires `context` once per model
 * step and rebuilds `system[]` each time, so the turn's block is carried again without a new
 * recall. One line, no memory lines — the ids were already logged by the turn's `inject`.
 */
function logCarry(sessionID: string, agentName: string, memories: number): void {
  appendInjectionLog([
    `${new Date().toISOString()} carry session=${sessionID} agent=${agentName} hook=context ` +
      `memories=${memories} note=same-turn`,
  ]);
}

function appendInjectionLog(lines: string[]): void {
  const root = process.env.CORE_BRAIN_HOME ?? `${os.homedir()}/.config/core-brain`;
  try {
    fs.mkdirSync(`${root}/logs`, { recursive: true });
    fs.appendFileSync(`${root}/logs/injection.log`, `${lines.join("\n")}\n`);
  } catch {
    /* the log is a convenience, never a reason to fail a hook */
  }
}

/** Secret-shaped spans a query preview must not carry: `key=value` credentials and long tokens. */
const SECRET_ASSIGNMENT = /\b(password|passwd|senha|token|secret|api[_-]?key)\s*[:=]\s*\S+/gi;
const SECRET_TOKEN = /\b[A-Za-z0-9+/_-]{32,}\b/g;
const QUERY_PREVIEW_CHARS = 100;

/** `query="<first 100 chars, one line, secrets redacted>"`, or `query=none` with no query. */
function queryField(query?: string): string {
  if (!query || query.trim() === "") return "query=none";
  const preview = query
    .replace(/\s+/g, " ")
    .trim()
    .replace(/"/g, "'")
    .replace(SECRET_ASSIGNMENT, "$1=[redacted]")
    .replace(SECRET_TOKEN, "[redacted]")
    .slice(0, QUERY_PREVIEW_CHARS);
  return `query="${preview}"`;
}

// ---------------------------------------------------------------------------
// Plugin definition.
// ---------------------------------------------------------------------------

export default {
  id: "core-brain",
  async setup(ctx: CoreBrainPluginContext) {
    const debugRaw = process.env[DEBUG_ENV];
    const debugEnabled =
      typeof debugRaw === "string" &&
      debugRaw !== "" &&
      debugRaw !== "0" &&
      debugRaw.toLowerCase() !== "false";
    const dataRoot = resolveDataRoot(ctx);

    const debugLog = (message: string): void => {
      if (!debugEnabled) return;
      try {
        fs.mkdirSync(dataRoot, { recursive: true });
        fs.appendFileSync(
          path.join(dataRoot, "debug.log"),
          `[${new Date().toISOString()}] ${LOG_TAG} ${message}\n`,
        );
      } catch {
        // Logging is advisory — it must never break a tool call or a prompt.
      }
    };

    // Config is loaded + validated HERE, at init, before any read/write (§6.4).
    // The failure is CAPTURED instead of thrown: a plugin setup failure must
    // never break the host session of an existing agent — every core_memory
    // call then answers with the same clear ERROR naming the rule (§6.4/§8).
    let engine: Engine | null = null;
    let engineError: string | null = null;
    // The memory lives in the core-brain service, loaded once for every CLI. The engine is loaded here only
    // when this plugin was given its own store (`home`/`configPath`, as the tests do) or when
    // CORE_BRAIN_ENGINE=local says so. Service down: memory is off and logged until it answers (fail open) —
    // never a second engine of 1 GB in this process.
    const ownStore = Boolean(ctx.options?.home || ctx.options?.configPath) || process.env.CORE_BRAIN_ENGINE === "local";
    if (!ownStore) {
      engine = await createRemoteEngine();
      debugLog(`engine: core-brain service at ${serviceUrl()}`);
    } else try {
      engine = createEngine({
        home: dataRoot,
        configPath: resolveOptionConfigPath(ctx),
      });
    } catch (error) {
      engineError =
        error instanceof InvalidConfigurationError
          ? `${error.name} (${error.code}): ${error.message}`
          : describeError(error);
      console.error(`${LOG_TAG} engine init failed: ${engineError}`);
    }

    async function execute(
      input: unknown,
      toolArg?: unknown,
    ): Promise<{ content: string }> {
      // `help` never reads or writes memory, so it needs no session, no agent and no engine.
      const helpRecord = asRecord(input);
      if (helpRecord?.op === "help") return { content: helpText(helpRecord.topic) };
      const sessionID = resolveSessionID(toolArg);
      if (!sessionID) {
        return {
          content:
            "ERROR: core_memory could not determine this session's id; " +
            "nothing was read or written.",
        };
      }
      const parsed = buildRequest(input);
      if (!parsed.ok) return { content: `ERROR: ${parsed.error}` };
      if (!engine) {
        return {
          content:
            `ERROR: core-brain is not configured: ` +
            `${engineError ?? "engine unavailable"}`,
        };
      }
      const agentName = await resolveSessionAgent(ctx, sessionID);
      debugLog(
        `core_memory op=${parsed.request.op} sessionID=${sessionID} ` +
          `agent=${agentName ?? "<unresolved>"}`,
      );
      if (!agentName) {
        return {
          content:
            "ERROR: core-brain could not resolve the running agent for this " +
            "session; nothing was read or written.",
        };
      }
      try {
        const result = await engine.invoke(agentName, parsed.request);
        // Every memory written is a TRAINING CASE (USER, 2026-11-19): one line beside the virgin
        // Laya model, with the context that produced it and an EMPTY vote. No `memoryTestSet` in
        // config = no dataset, which is the community default.
        if (parsed.request.op === "store") {
          const modelDir = engine.memoryTestSet();
          if (modelDir) {
            const stored = result as { id?: unknown };
            const request = parsed.request as { text?: string };
            appendMemoryCase(memoryCasePath(modelDir), {
              id: String(stored?.id ?? ""),
              agent: agentName,
              session: sessionID,
              prompt: LAST_PROMPTS.get(sessionID) ?? null,
              memory: String(request.text ?? ""),
            });
          }
        }
        return { content: JSON.stringify(result) };
      } catch (error) {
        const message =
          error instanceof InvalidConfigurationError
            ? `${error.name} (${error.code}): ${error.message}`
            : describeError(error);
        return { content: `ERROR: ${message}${helpPointer(parsed.request.op)}` };
      }
    }

    const registrations: Registration[] = [];

    try {
      const transform = ctx.tool?.transform;
      if (typeof transform === "function") {
        registrations.push(
          await transform.call(ctx.tool, (editor) => {
            editor.add({
              name: "core_memory",
              description: TOOL_DESCRIPTION,
              input: TOOL_SCHEMA,
              // First-class on purpose (USER, 2026-11-29). In Code Mode the model had to WRITE
              // JavaScript to call this tool, and a wrong assumption about the return shape silently
              // threw the answer away — measured 2026-11-29: fifteen scheduled dream passes ran
              // (`errors=0`) and not one memory was written, because the model tested
              // `typeof r === "object"` on a JSON string and discarded the episodes. A direct tool
              // costs its schema (~400 tokens) in every request, and buys a call with no code.
              options: { codemode: false },
              execute,
            });
          }),
        );
      } else {
        console.error(
          `${LOG_TAG} ctx.tool.transform is unavailable; core_memory was not registered.`,
        );
      }
    } catch (error) {
      console.error(`${LOG_TAG} tool registration failed:`, error);
    }

    // -------------------------------------------------------------------
    // Automatic layer (Fatia 2, test/CONTRACT.md §9): A1/A2/A3.
    // `inject` is resolved by the engine (never by the caller) and the gate
    // runs BEFORE any recall; every hook degrades instead of throwing.
    // -------------------------------------------------------------------

    const isOptedIn = (agentName: string): boolean => {
      if (!engine) return false;
      try {
        return engine.resolvePolicy(agentName).inject === true;
      } catch {
        return false;
      }
    };

    /** The injection log is OFF unless `config.json` says otherwise (USER, 2026-12-03). */
    const logsInjection = (): boolean => {
      if (!engine) return false;
      try {
        return engine.injectionLog() === true;
      } catch {
        return false;
      }
    };


    /**
     * Recalls texts, or `null` when the read itself failed.
     *
     * Every caller of this helper is a HOOK, and a hook reads on the model's
     * behalf, not for the model: it passes `countRetrievals: false` so the
     * automatic layer never inflates the ranking it is ranked by. Counting
     * those reads kept the same five memories at the top of every session
     * forever (2026-11-19).
     */
    const recallTexts = async (
      agentName: string,
      limit: number,
      from?: "self",
    ): Promise<string[] | null> => {
      if (!engine) return null;
      try {
        const result =
          from === "self"
            ? await engine.invoke(agentName, {
                op: "recall",
                limit,
                from,
                countRetrievals: false,
              })
            : await engine.invoke(agentName, { op: "recall", limit, countRetrievals: false });
        return recalledTexts(result);
      } catch (error) {
        debugLog(`recall failed for agent=${agentName}: ${describeError(error)}`);
        return null;
      }
    };

    /**
     * Builds the block's contents: TWO halves, each up to `perHalf` memories
     * (USER, 2026-11-19) — the most voted GLOBAL records, then the agent's own.
     * Cross-agent spaces are deliberately left out: the automatic block is the
     * shared knowledge plus this agent's knowledge, not a rumour mill.
     * Returns `null` when the read failed, so the caller can skip instead of
     * injecting half a block.
     */
    const collectBlock = async (
      agentName: string,
      perHalf: number,
      query?: string,
    ): Promise<InjectedRecord[] | null> => {
      if (!engine) return null;
      const startedAt = Date.now();
      try {
        // A query turns the block from «the strongest records» into «the records this
        // session is about»; without one (session start) the store's strength order is
        // the only honest choice.
        const extra = query && query.trim() !== "" ? { query } : {};
        const [globalResult, ownResult] = await Promise.all([
          engine.invoke(agentName, {
            op: "recall",
            limit: perHalf,
            from: "global",
            countRetrievals: false,
            ...extra,
          }),
          engine.invoke(agentName, {
            op: "recall",
            limit: perHalf,
            from: "self",
            countRetrievals: false,
            ...extra,
          }),
        ]);
        const searched = "query" in extra;
        const records = [
          ...recalledRecords(globalResult, "global", searched),
          ...recalledRecords(ownResult, "agent", searched),
        ];
        logTiming(
          `collectBlock agent=${agentName} perHalf=${perHalf} ` +
            `query=${query && query.trim() !== "" ? "yes" : "no"} ms=${Date.now() - startedAt} ` +
            `memories=${records.length}`,
        );
        return records;
      } catch (error) {
        debugLog(`block recall failed for agent=${agentName}: ${describeError(error)}`);
        return null;
      }
    };

    /**
     * Places the block in the context event's `system[]` — the ONLY injection channel.
     *
     * <p>Before 2026-11-19 a present marker meant «skip»: the block entered once per
     * session and never followed the conversation. Now the marker means «this is the
     * part to REPLACE», so the block tracks the subject; identical content is still a
     * no-op, so nothing churns. A missing or non-array `system` is a no-op.
     */
    const injectBlock = (event: SessionHookEvent, block: string): boolean => {
      const system = event?.system;
      if (!Array.isArray(system)) return false;
      const at = system.findIndex((part) => {
        const text = (part as { text?: unknown } | null)?.text;
        return typeof text === "string" && text.includes(INJECT_MARKER);
      });
      if (at === -1) {
        system.push({ type: "text", text: block });
        return true;
      }
      const current = system[at] as { text?: unknown };
      if (current.text === block) return false;
      system[at] = { ...(system[at] as object), text: block } as (typeof system)[number];
      return true;
    };

    /**
     * Persists one durable learning, deduped on `text + origin` (plan D7): the
     * same statement twice yields exactly one record. Rollback is
     * `core_memory forget id=<id>` (the op already exists).
     */
    const storeLearning = async (
      agentName: string,
      text: string,
      origin: "prompt" | "compaction",
    ): Promise<void> => {
      if (!engine) return;
      const existing = await recallTexts(agentName, 100, "self");
      if (existing !== null && existing.includes(text)) return;
      const stored = await engine.invoke(agentName, {
        op: "store",
        text,
        meta: { origin, type: learningKind(text), dedupeKey: `${text}\n${origin}` },
      });
      const id = (stored as { id?: unknown } | null)?.id;
      debugLog(
        `learn: stored id=${typeof id === "string" ? id : "?"} origin=${origin} ` +
          `agent=${agentName} chars=${text.length}`,
      );
    };

    /** A1 — `context`: automatic injection (read side), opt-in gated. */
    const onContext = async (event: SessionHookEvent): Promise<void> => {
      try {
        const sessionID = event?.sessionID;
        if (typeof sessionID !== "string" || !sessionID) return;
        const agentName = await resolveSessionAgent(ctx, sessionID);
        const logging = logsInjection();
        if (!agentName) {
          if (logging) logInjection(sessionID, "?", "context", [], "agent-unknown");
          return;
        }
        if (!isOptedIn(agentName)) {
          // gate BEFORE the recall
          if (logging) logInjection(sessionID, agentName, "context", [], "not-opted-in");
          return;
        }
        // Two halves plus the question (USER, 2026-11-20: switched back on — with the SQLite store
        // the block costs 70 ms, not the 17.5 s that had justified switching it off).
        const hookStartedAt = Date.now();
        const perHalf = engine ? engine.memoriesPerContext() : 5;
        if (perHalf <= 0) {
          if (logging) logInjection(sessionID, agentName, "context", [], "memoriesPerContext=0");
          return;
        }
        const query = blockQuery(sessionID);
        const turn = TURN_BLOCKS.get(sessionID);
        if (turn && turn.query === query) {
          // A later step of the same turn: same query, same block — carry it, no new recall.
          if (turn.records.length > 0) injectBlock(event, turn.block);
          if (logging) logCarry(sessionID, agentName, turn.records.length);
          return;
        }
        const records = await collectBlock(agentName, perHalf, query);
        logTiming(
          `contextHook agent=${agentName} ms=${Date.now() - hookStartedAt} ` +
            `memories=${records === null ? "fail" : records.length}`,
        );
        if (records === null) {
          if (logging) logInjection(sessionID, agentName, "context", [], "recall-failed", query);
          return;
        }
        const block = composeContextBlock(
          records.map((record) => record.text),
          agentName,
        );
        TURN_BLOCKS.set(sessionID, { query, records, block });
        if (records.length === 0) {
          // A query nothing agreed with carries nothing — not an empty header pretending.
          if (logging) logInjection(sessionID, agentName, "context", [], "no-match", query);
          return;
        }
        if (logging) {
          logInjection(sessionID, agentName, "context", records, query ? undefined : "cold-start", query);
        }
        if (injectBlock(event, block)) {
          debugLog(
            `inject: session=${sessionID} agent=${agentName} chars=${block.length}`,
          );
        } else if (logging) {
          logInjection(sessionID, agentName, "context", [], "unchanged");
        }
      } catch (error) {
        console.error(`${LOG_TAG} context hook failed:`, error);
      }
    };

    /** A2 — `prompt`: automatic learning (write side), READ-ONLY over the event. */
    const onPrompt = async (event: SessionHookEvent): Promise<void> => {
      try {
        const sessionID = event?.sessionID;
        if (typeof sessionID !== "string" || !sessionID) return;
        // Fallback for tool calls whose second argument carries no id.
        activeSessionID = sessionID;
        const prompt = asRecord(event?.prompt);
        const text = typeof prompt?.text === "string" ? prompt.text : null;
        // The subject the next block is searched by. This hook is the ONLY place USER
        // text is read, so it is the only honest source — and it runs before the next
        // `context`. A session with no prompt yet keeps the strength-ordered block.
        if (text !== null && text.trim() !== "") LAST_PROMPTS.set(sessionID, text);
        if (!engine) return;
        const agentName = await resolveSessionAgent(ctx, sessionID);
        if (!agentName || !isOptedIn(agentName)) return;
        if (text === null) return;
        for (const learning of extractLearnings(text)) {
          await storeLearning(agentName, learning, "prompt");
        }
      } catch (error) {
        // The hook must never break prompt admission.
        console.error(`${LOG_TAG} prompt hook failed:`, error);
      }
    };

    /** A3 — `compaction`: carry the block + learn from the discarded messages. */
    const onCompaction = async (event: SessionHookEvent): Promise<void> => {
      try {
        const sessionID = event?.sessionID;
        if (typeof sessionID !== "string" || !sessionID) return;
        const agentName = await resolveSessionAgent(ctx, sessionID);
        const logging = logsInjection();
        if (!agentName) {
          if (logging) logInjection(sessionID, "?", "compaction", [], "agent-unknown");
          return;
        }
        if (!isOptedIn(agentName)) {
          if (logging) logInjection(sessionID, agentName, "compaction", [], "not-opted-in");
          return;
        }
        // The SAME shape as the session start (USER, 2026-11-20): the same two halves, the same
        // `memoriesPerContext`, and the SAME question — the USER's last message — so the carried
        // block describes the live subject and not an old snapshot.
        const carryPerHalf = engine ? engine.memoriesPerContext() : 5;
        if (carryPerHalf <= 0) {
          if (logging) logInjection(sessionID, agentName, "compaction", [], "memoriesPerContext=0");
          return;
        }
        const carryStartedAt = Date.now();
        const carryQuery = LAST_PROMPTS.get(sessionID);
        const records = await collectBlock(agentName, carryPerHalf, carryQuery);
        logTiming(
          `compactionHook agent=${agentName} ms=${Date.now() - carryStartedAt} ` +
            `memories=${records === null ? "fail" : records.length}`,
        );
        if (records === null) {
          if (logging) {
            logInjection(sessionID, agentName, "compaction", [], "recall-failed", carryQuery);
          }
        } else {
          if (logging) {
            const note = carryQuery ? undefined : "cold-start";
            logInjection(sessionID, agentName, "compaction", records, note, carryQuery);
          }
          const block = composeContextBlock(
            records.map((record) => record.text),
            agentName,
          );
          if (injectBlock(event, block)) {
            debugLog(
              `compaction hook: carried agent=${agentName} chars=${block.length}`,
            );
          } else if (logging) {
            logInjection(sessionID, agentName, "compaction", [], "unchanged");
          }
        }
        const discarded = new Set(messageTexts(event?.messages));
        for (const messageText of discarded) {
          for (const learning of extractLearnings(messageText)) {
            await storeLearning(agentName, learning, "compaction");
          }
        }
        // `event.result` is NEVER written: the host keeps its summary.
      } catch (error) {
        console.error(`${LOG_TAG} compaction hook failed:`, error);
      }
    };

    // The three hooks share one defensive envelope: `typeof hook === "function"`
    // inside `try/catch`, each `Registration` disposed by the returned disposer.
    const hookHandlers: Array<{
      name: SessionHookName;
      handler: (event: SessionHookEvent) => Promise<void>;
    }> = [
      { name: "context", handler: onContext },
      { name: "prompt", handler: onPrompt },
      { name: "compaction", handler: onCompaction },
    ];
    const hook = ctx.session?.hook;
    if (typeof hook === "function") {
      for (const entry of hookHandlers) {
        try {
          registrations.push(
            await hook.call(ctx.session, entry.name, entry.handler),
          );
        } catch (error) {
          console.error(
            `${LOG_TAG} ${entry.name} hook registration failed:`,
            error,
          );
        }
      }
    } else {
      console.error(
        `${LOG_TAG} ctx.session.hook is unavailable; the automatic-layer hooks were not registered.`,
      );
    }

    return () => {
      for (const registration of registrations) {
        void Promise.resolve(registration.dispose?.()).catch(() => {});
      }
    };
  },
};
