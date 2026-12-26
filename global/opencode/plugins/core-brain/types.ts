// types.ts — shared types for the core-brain plugin (spec §4, §7.2) .
//
// Type-only module: it carries no runtime code and store.ts imports it with
// `import type`, so it is fully erased by Node's type-stripping and adds no
// runtime dependency. Keeping it separate keeps the public shapes (the
// `core_memory` request/result JSON) in one place for the tool layer.
//
// The D4 injection seams (`Embedder`/`Reranker`) are OWNED by the engine
// modules and merely RE-EXPORTED here (test/CONTRACT.md §8.2): never redefine
// them in this file. The re-export is `import type` + `export type`, so it stays
// fully erased.

import type { Embedder } from "./engine/embedder.ts";
import type { DreamMemoryRow, DreamRunRow } from "./engine/persistence.ts";
import type { Reranker } from "./engine/reranker.ts";

export type { Embedder, Reranker };

/** One row of `config.json` `agents[]` (spec Q3). */
export interface AgentPolicy {
  name: string;
  hasGlobalAccess: boolean;
  private: boolean;
  /**
   * Automatic-layer opt-in (Fatia 2, test/CONTRACT.md §9.1): a NEW, separate
   * boolean key, `false` by default. `true` is the ONLY way an agent receives
   * the automatic block; `name`/`private`/`hasGlobalAccess` do NOT enable it.
   * A present non-boolean is refused at init like the other booleans.
   */
  inject: boolean;
  /** `false` turns every memory op off for this agent, and the automatic layer with it. Default `true`. */
  memory: boolean;
}

/** The whole `config.json` document. */
export interface CoreBrainConfig {
  agents: AgentPolicy[];
}

/** A stored record lives either in an agent space or in the global space. */
export type MemoryScope = "agent" | "global";

/** The write/read target as the caller writes it (spec §7.2). */
export type NamespaceTarget = "self" | "global" | `agent:${string}`;

/** One memory record on disk (spec §4). */
export interface MemoryRecord {
  id: string;
  agent: string;
  scope: MemoryScope;
  text: string;
  meta?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  score: number;
  /** Soft retire (M8): set when the record is forgotten; empty = active. */
  retiredAt?: string;
  /** `core_feedback` signal; absent = neutral (useful = useless = 0). */
  feedback?: { useful: number; useless: number };
}

/**
 * One episodic memory record on disk (Fatia 3, test/CONTRACT.md §10.1): *what
 * happened*, with a date — distinct from the undated engrams (`MemoryRecord`).
 * `agent` is required on every episode created by the `episode` op (always the
 * caller's SESSION identity, never a tool argument, §10.3) and is copied
 * **verbatim** on imported episodes; the importer invents nothing, so an
 * ownerless import keeps no `agent` key (§10.5).
 */
export interface Episode {
  /** `EP-<epoch ms>-<4 chars>` — readable, sortable, the PLUR shape. */
  id: string;
  /** ISO 8601 timestamp of the event. */
  at: string;
  /** Who wrote it — the caller's session identity, never a tool argument. */
  agent: string;
  /** The narrative: what happened. */
  summary: string;
  sessionId?: string;
  channel?: string;
  tags?: string[];
  /** Set by `dream` — the memories that came out of this episode. */
  engramIds?: string[];
  /**
   * Set by `dream` — logical removal (USER, 2026-11-19): the episode stays on disk, but no future
   * dream proposes it again.
   */
  dreamedAt?: string;
}

/**
 * One dream: the pass that turned episodes into memories (USER, 2026-11-19). It links both ways —
 * the episodes it read and the memories it created — and carries the DREAM date, which is the date
 * a memory reports when it says it was dreamed.
 */
export interface DreamRecord {
  id: string;
  at: string;
  episodes: string[];
  /** Memories created by this dream. */
  memories: string[];
  /** Memories that already existed and were REINFORCED instead of duplicated (USER, 2026-11-19). */
  reinforced?: string[];
}

/** `core_memory({ op: "dream" })` result: the listing, or the dream that was written. */
export interface DreamResult {
  ok: true;
  /** Present when the call listed the episodes to dream (no payload). */
  episodes?: Episode[];
  /** The master switch, as the listing reports it: false = the feature is off in the config. */
  dreamsEnabled?: boolean;
  /** The idle threshold the scheduler must respect, read from the config (default 4 hours). */
  idleHoursRequired?: number;
  /** How many episodes one dream may read, read from the config (0 = no ceiling). */
  episodesPerPass?: number;
  /** Present when the call performed the dream. */
  dreamId?: string;
  /** Retired records moved to `memories_history` when the pass closed. */
  archived?: number;
  /** Ids of the memories the dream CREATED. */
  memories?: string[];
  /**
   * Ids of the memories the dream REINFORCED instead of creating a second record: the exact twin,
   * and — since 2026-11-20 — the memory that said the same thing in other words, which absorbed the
   * new text and the new score.
   */
  reinforced?: string[];
}

/** `core_memory({ op: "episode" })` result (CONTRACT §10.2). */
export interface EpisodeResult {
  ok: true;
  id: string;
  /** The label format of `store`/`scanned`: `agent:<A>` or `"global"`. */
  ns: string;
}

/** `core_memory({ op: "timeline" })` result (CONTRACT §10.2). */
export interface TimelineResult {
  results: Episode[];
  /** Exactly the namespaces consulted, in the `scanned` label format. */
  scanned: string[];
}

/** `vectors/<ns>/index.json` — real vectors, keyed by record id. */
export interface VectorIndex {
  embedder: string;
  dim: number;
  /** Model-artifact fingerprint (D5); a mismatch makes the index stale. */
  revision: string;
  vectors: Record<string, number[]>;
}

/**
 * `.code` of the error `recall` throws when a namespace has records and an
 * index whose `embedder`/`dim`/`revision` differ from the active engine — or
 * records and no index at all (CONTRACT §8.4, D5/AC6). The runtime error class
 * lives where it is thrown (`store.ts`), keeping this module type-only.
 */
export type StaleIndexErrorCode = "STALE_INDEX";

/** One `recall` hit as returned to the caller (spec §7.2, CONTRACT §8.3). */
export interface RecallHit {
  id: string;
  text: string;
  agent: string;
  scope: MemoryScope;
  /** The fused RRF score; same value as `rrf` (existing key, CONTRACT §8.3). */
  score: number;
  /** The RRF fused score: Σ 1/(60 + rank + 1) over the legs (CONTRACT §8.3). */
  rrf: number;
  /**
   * Raw per-leg scores for external RRF recomputation (ORACLE ruling of
   * 2026-10-03 18:20, CONTRACT §8.6); `null` = absent from that leg. Optional,
   * so the default shape is unchanged.
   */
  legs?: { bm25: number | null; vector: number | null };
  score: number;
  /** When the memory last changed or was marked useful — what the age discount counts from. */
  updatedAt?: string;
  /**
   * The record's metadata, when it has any — this is where a dreamed memory says it was dreamed
   * (`meta.dreams` with the dream id and DATE, USER 2026-11-19).
   */
  meta?: Record<string, unknown>;
}

/** `core_memory({ op: "who" })` result. */
export interface WhoResult {
  agent: string;
  name: string;
  private: boolean;
  hasGlobalAccess: boolean;
  memory: boolean;
  dataDir: string;
}

/** `core_memory({ op: "store" })` result. */
export interface StoreResult {
  ok: true;
  id: string;
  scope: MemoryScope;
  ns: string;
  /** The text was already an active memory of `ns`: `id` is that memory and nothing was written. */
  duplicate?: true;
}

/** How the last `recall` ranked (CONTRACT §8.3). */
export type RecallMode = "hybrid" | "hybrid-degraded" | "bm25-only";

/** `core_memory({ op: "recall" })` result. */
export interface RecallResult {
  results: RecallHit[];
  scanned: string[];
  /** Ranking mode actually used (CONTRACT §8.3). */
  mode: RecallMode;
  /** Candidates the reranker actually reordered; 0 when off (CONTRACT §8.3). */
  reranked: number;
}

/** `core_memory({ op: "forget" })` result. */
export interface ForgetResult {
  ok: true;
  retired: string[];
}

/** `core_memory({ op: "feedback" })` result. */
export interface FeedbackResult {
  ok: true;
  id: string;
  usefulness: { useful: number; useless: number };
}

/** Per-namespace counts as reported by `status` (spec §3 row 7). */
export interface StatusNamespaceCount {
  ns: string;
  records: number;
  retired: number;
  score: number;
}

/** `core_memory({ op: "status" })` result — counts only, no memory text. */
export interface StatusResult {
  storageRoot: string;
  configPath: string;
  embedder: string;
  dim: number;
  namespaces: StatusNamespaceCount[];
  totals: { records: number; retired: number; score: number };
}

/** One `doctor` check (AC6 shape). */
export interface DoctorCheck {
  id: string;
  ok: boolean;
  detail: string;
}

/** `core_memory({ op: "doctor" })` result. */
export interface DoctorResult {
  ok: boolean;
  checks: DoctorCheck[];
}

/** Per-namespace throughput for `receipt`. */
export interface ReceiptNamespaceCount {
  ns: string;
  stored: number;
  retrieved: number;
  hits: number;
}

/** `core_memory({ op: "receipt" })` result (spec §3 row 9 shape). */
export interface ReceiptResult {
  stored: number;
  retrieved: number;
  hits: number;
  byNamespace: ReceiptNamespaceCount[];
}

/** `core_memory({ op: "admin" })` result — the single dispatcher error shape. */
export interface AdminResult {
  ok: true;
  action: string;
  detail?: string;
  /**
   * `dedupe` only: one entry per group of records that say the same thing.
   * `kind` says which pass found it — `text` (equal normalised text) or `semantic` (vectors at or
   * above `minCosine`, i.e. the same meaning in different words); the semantic fields carry the
   * evidence of the merge.
   */
  groups?: Array<{
    ns: string;
    kept: string;
    retired: string[];
    kind?: "text" | "semantic";
    /** `semantic` only: the weakest cosine inside the group — the evidence for the merge. */
    cosine?: number;
    /** `semantic` only: how many absorbed texts were joined into the survivor's text. */
    merged?: number;
    /** `semantic` only: how many did not fit inside the 600-character ceiling. */
    skipped?: number;
  }>;
  /** `dream-memories` only: the pairs waiting for an agent's verdict (or every row of a status). */
  dreamMemories?: DreamMemoryRow[];
  /** `dreams` only: the passes, newest first. */
  dreams?: DreamRunRow[];
  /**
   * `synthesis-pairs` only: the dreams the night should write. Each entry is a GROUP — two or more
   * memories that say the same thing in other words, joined when the pairs share a memory — with
   * the strongest cosine that brought them in (USER, 2026-11-21).
   */
  synthesisPairs?: Array<{
    ns: string;
    members: Array<{ id: string; text: string; score: number }>;
    cosine: number;
    /** The first two members under the old keys: kept so an older reader still has something. */
    a: { id: string; text: string; score: number };
    b: { id: string; text: string; score: number };
  }>;
}

export type CoreMemoryResult =
  | WhoResult
  | StoreResult
  | RecallResult
  | ForgetResult
  | FeedbackResult
  | EpisodeResult
  | TimelineResult
  | DreamResult
  | StatusResult
  | DoctorResult
  | ReceiptResult
  | AdminResult;

/**
 * The `core_memory` request. `agentName` is NOT part of it on purpose (spec
 * §7.1): identity is trusted infrastructure data injected by the tool layer.
 *
 * Tool-facing ops (`core_memory`): `who`, `store`, `recall`, `forget`, `feedback`,
 * `episode`, `timeline`, `dream` (Fatia 3, CONTRACT §10.2).
 * Engine-only ops (reached by the MCP through the same `engine.invoke` seam
 * with the admin identity — spec §6/M9): `status`, `doctor`, `receipt`, `admin`.
 */
export type CoreMemoryRequest =
  | { op: "who" }
  | { op: "store"; text: string; target?: NamespaceTarget; meta?: Record<string, unknown> }
  | {
      op: "recall";
      query?: string;
      limit?: number;
      from?: NamespaceTarget;
      /**
       * INTERNAL, never offered to an agent: `false` reads without counting a
       * retrieval. The automatic context injection uses it, because counting a
       * read nobody asked for made the same five memories win forever
       * (2026-11-19: the injection itself incremented the ranking it was
       * ranked by).
       */
      countRetrievals?: boolean;
    }
  | { op: "forget"; id?: string; query?: string; target?: "self" | "global" }
  | { op: "feedback"; id: string; useful: boolean }
  | {
      op: "episode";
      summary: string;
      tags?: string[];
      sessionId?: string;
      /** Own space by default; `"global"` only with `hasGlobalAccess` (§10.2). */
      target?: "self" | "global";
    }
  | {
      op: "timeline";
      query?: string;
      since?: string;
      until?: string;
      tags?: string[];
      limit?: number;
      /** Identical to `recall`: `"self"` | `"global"` | `"agent:<X>"`; omitted = readable union. */
      from?: NamespaceTarget;
    }
  | {
      op: "dream";
      /** Omitted with `memories` too: the call only lists the episodes waiting to be dreamed. */
      episodeIds?: string[];
      memories?: Array<{ text: string; meta?: Record<string, unknown> }>;
      /** Bypass the daily dream limit (a deliberate manual run). */
      force?: boolean;
    }
  | { op: "status"; ns?: string }
  | { op: "doctor" }
  | { op: "receipt"; ns?: string; days?: number }
  | {
      op: "admin";
      action:
        | "purge"
        | "reindex"
        | "export"
        | "import"
        | "compact"
        | "dedupe"
        | "dreams"
        | "dream-memories"
        | "dream-memory"
        | "archive"
        | "history";
      args?: Record<string, unknown>;
    };

/** Options accepted by `createEngine` (spec Q3 precedence). */
export interface EngineOptions {
  /** Data root; defaults to `CORE_BRAIN_HOME ?? ~/.config/core-brain`. */
  home?: string;
  /** Explicit config file (highest precedence). */
  configPath?: string;
  /** D4 injection seam; never a `core_memory` input (test/CONTRACT.md §8.2). */
  embedder?: Embedder;
  /** D4 injection seam; never a `core_memory` input (test/CONTRACT.md §8.2). */
  reranker?: Reranker;
}

/** The engine the tool layer drives (test-facing seam, test/CONTRACT.md §2). */
export interface Engine {
  /**
   * `agentName` is trusted infrastructure identity; `invoke` == `core_memory`.
   * D3: `invoke` is ASYNC — every caller must `await` it (CONTRACT §2/§8.1).
   */
  invoke(agentName: string, request: CoreMemoryRequest): Promise<CoreMemoryResult>;
  /**
   * Reads the running agent's RESOLVED policy — the automatic layer's `inject`
   * opt-in is resolved by the ENGINE (Fatia 2, CONTRACT §9.1), never from the
   * caller. An agent absent from `config.json` resolves to the default policy
   * (never throws), exactly like `who`.
   */
  resolvePolicy(agentName: string): AgentPolicy;
  /**
   * The policies written in `config.json` (agents absent from it resolve to the default policy). Lets a
   * client that reaches the engine over HTTP answer `resolvePolicy` without a round trip.
   */
  policies(): AgentPolicy[];
  /**
   * How many memories the automatic block carries, read from `config.json`
   * (`memoriesPerContext`, default 5) — ONE setting for every agent (USER,
   * 2026-11-19: one global setting is enough). `0` means no block.
   */
  memoriesPerContext(): number;
  /** Whether a compaction stores learnings (`compactionLearnings`, off unless `true`). */
  compactionLearnings(): boolean;
  /** Whether the USER's message stores learnings (`promptLearnings`, off unless `true`). */
  promptLearnings(): boolean;
  /**
   * Where the memory-quality training set lives (`memoryTestSet` in `config.json`), or `null` when
   * the vault does not keep one. Every memory written is appended there as a case with an empty vote
   * (USER, 2026-11-19).
   */
  memoryTestSet(): string | null;
}
