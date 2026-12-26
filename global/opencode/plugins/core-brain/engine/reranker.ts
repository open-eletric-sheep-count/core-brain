// engine/reranker.ts — the reranker seam: an injected Reranker reorders the head of the
// fused result; without one the RRF order stands.
//
// Portions ported from plur-ai/plur packages/core@0.21.0 (Apache-2.0); modified
// for core-brain. See NOTICE.
//
// The ms-marco cross-encoder was removed on 2026-12-24 (USER): English-only, trained on data
// licensed for non-commercial research, and never switched on. A multilingual reranker of
// core-brain's own is a pending task; it plugs into this seam.

// ---------------------------------------------------------------------------
// Public seam (test/CONTRACT.md §8.2 — types.ts re-exports this at step 1.6)
// ---------------------------------------------------------------------------

/** The reranker seam (D4). `scoreBatch` is await-tolerant like the embedder. */
export interface Reranker {
  /** "off" | "fixture-rerank" | the name of an injected reranker. */
  name: string;
  scoreBatch(query: string, docs: string[]): number[] | Promise<number[]>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The off adapter's name (index.js:2983). */
export const OFF_RERANKER_NAME = "off";
/** `rerank.topK ?? 50` (index.js:3157). */
export const RERANKER_TOP_K_DEFAULT = 50;

// ---------------------------------------------------------------------------
// Off adapter (index.js:3024-3036)
// ---------------------------------------------------------------------------

/** The off adapter: scores everything 0 and never reorders (PLUR shape). */
export function createOffReranker(): Reranker {
  return {
    name: OFF_RERANKER_NAME,
    scoreBatch(_query: string, docs: string[]): number[] {
      return docs.map(() => 0);
    },
  };
}

/** `isRerankerOff` (index.js:3034): absent or named "off". */
export function isRerankerOff(reranker?: Reranker): boolean {
  return !reranker || reranker.name === OFF_RERANKER_NAME;
}

// ---------------------------------------------------------------------------
// applyReranker (index.js:3150-3175)
// ---------------------------------------------------------------------------

/** The outcome of a rerank pass. `degraded` is the observable failure signal. */
export interface RerankOutcome<T> {
  /** The (possibly reordered) candidates; the RRF order on any failure. */
  items: T[];
  /** Head length actually reordered; 0 when off, empty, or failed. */
  count: number;
  /** true only when the reranker was ON and failed (D7: mode -> hybrid-degraded). */
  degraded: boolean;
  /** The failure detail when `degraded` is true. */
  error?: string;
}

/**
 * Ported `applyReranker` (index.js:3150-3175), generic over the candidate and
 * with `docs` parallel to `candidates` (core-brain keeps the record outside the
 * hit). topK = `min(candidates, 50)`; the head is reordered by the cross-encoder
 * descending and the tail is kept; any failure returns the input unchanged with
 * `count: 0` and `degraded: true`.
 */
export async function applyReranker<T>(
  candidates: T[],
  docs: string[],
  query: string,
  reranker?: Reranker,
  topK: number = RERANKER_TOP_K_DEFAULT,
): Promise<RerankOutcome<T>> {
  if (isRerankerOff(reranker) || candidates.length === 0) {
    return { items: candidates, count: 0, degraded: false };
  }
  const headSize = Math.max(1, Math.min(candidates.length, topK));
  const head = candidates.slice(0, headSize);
  const tail = candidates.slice(headSize);
  try {
    const scores = await reranker!.scoreBatch(query, docs.slice(0, headSize));
    if (!Array.isArray(scores) || scores.length !== head.length) {
      const got = Array.isArray(scores) ? scores.length : 0;
      return {
        items: candidates,
        count: 0,
        degraded: true,
        error: `returned ${got} scores for ${head.length} candidates`,
      };
    }
    const reordered = head
      .map((item, index) => ({ item, score: scores[index] }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
    return { items: [...reordered, ...tail], count: head.length, degraded: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { items: candidates, count: 0, degraded: true, error: message };
  }
}
