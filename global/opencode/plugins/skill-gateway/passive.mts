// The passive skill search (USER, 2026-12-24), a Labs feature: off unless `"labs": true` in the
// core-brain config. Every USER message is compared, by meaning, with every skill's description, and
// the skills that fit are suggested to the agent without it asking. It uses core-brain's own
// multilingual model, so a message in any language finds a skill described in English. Nothing here
// ever fails the message: on any error the answer is simply no suggestion.

import { existsSync, readFileSync, statSync } from "node:fs";
import { createConfiguredEmbedder, type Embedder } from "../core-brain/engine/embedder.ts";
import { coreBrainConfig, labsEnabled } from "../core-brain/labs.mts";
import { appendRow, INDEX_FILE, PASSIVE_LOG } from "./skill-gateway.mts";
import { visibleTo } from "./tools.mts";

/**
 * The floor a skill must reach to be suggested: `passiveSkillMinSimilarity` in the core-brain config,
 * 0.7 when absent (USER, 2026-12-24). Measured the same day with the multilingual model: messages
 * unrelated to any skill scored 0.22–0.44, the clearest matches 0.54–0.61.
 */
export const DEFAULT_MIN_SIMILARITY = 0.7;
export const MAX_SUGGESTIONS = 3;
export const SUGGESTION_MARKER = "[skill-suggest]";
const SUMMARY_CHARS = 160;

interface IndexedSkill { id: string; description: string }
interface SkillVector extends IndexedSkill { vector: number[] }
export interface Suggestion { id: string; summary: string; similarity: number; suggested: boolean }

let embedder: Embedder | null = null;
let cached: { stamp: number; vectors: SkillVector[] } | null = null;
let building: Promise<SkillVector[]> | null = null;

function activeEmbedder(): Embedder {
  embedder ??= createConfiguredEmbedder();
  return embedder;
}

function indexStamp(): number {
  return existsSync(INDEX_FILE) ? statSync(INDEX_FILE).mtimeMs : 0;
}

function indexedSkills(): IndexedSkill[] {
  if (!existsSync(INDEX_FILE)) return [];
  const rows = JSON.parse(readFileSync(INDEX_FILE, "utf8")).skills ?? [];
  return rows
    .filter((row: IndexedSkill) => row.id && row.description)
    .map((row: IndexedSkill) => ({ id: row.id, description: row.description }));
}

async function embedSkills(model: Embedder, stamp: number): Promise<SkillVector[]> {
  const vectors: SkillVector[] = [];
  for (const skill of indexedSkills()) {
    const vector = await model.embed(`${skill.id.replace(/[-_]/g, " ")}: ${skill.description}`.slice(0, 1500));
    vectors.push({ ...skill, vector });
  }
  cached = { stamp, vectors };
  return vectors;
}

/** The skills' vectors, rebuilt when the index changes. While they are built, `null`: no suggestion yet. */
function skillVectors(model: Embedder): SkillVector[] | null {
  const stamp = indexStamp();
  if (cached && cached.stamp === stamp) return cached.vectors;
  if (!building) {
    building = embedSkills(model, stamp)
      .catch((error) => {
        console.error(`[skill-passive] skill vectors not built: ${(error as Error)?.message ?? error}`);
        return [];
      })
      .finally(() => { building = null; });
  }
  return null;
}

export function minSimilarity(): number {
  const value = coreBrainConfig().passiveSkillMinSimilarity;
  return typeof value === "number" && value > 0 && value <= 1 ? value : DEFAULT_MIN_SIMILARITY;
}

const cosine = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);

function summary(description: string): string {
  const sentence = description.split(/(?<=[.!?])\s/)[0] ?? description;
  return sentence.length > SUMMARY_CHARS ? `${sentence.slice(0, SUMMARY_CHARS - 1)}…` : sentence;
}

/**
 * The three skills closest to the message, best first, each marked `suggested` when it reaches the
 * floor. The ones below it are kept for the log: they are what tells whether the floor is right.
 * `visible` drops the skills the caller may not load before ranking, as `skills_search` does.
 */
export async function suggestSkills(
  text: string,
  model: Embedder = activeEmbedder(),
  visible: (id: string) => boolean = () => true,
): Promise<Suggestion[] | null> {
  const all = skillVectors(model);
  if (all === null) return null;
  const vectors = all.filter((skill) => visible(skill.id));
  if (vectors.length === 0) return [];
  const query = await model.embed(text);
  const floor = minSimilarity();
  return vectors
    .map((skill) => {
      const similarity = cosine(query, skill.vector);
      return { id: skill.id, summary: summary(skill.description), similarity, suggested: similarity >= floor };
    })
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, MAX_SUGGESTIONS);
}

export function composeSuggestion(candidates: Suggestion[]): string {
  const suggestions = candidates.filter((hit) => hit.suggested);
  if (suggestions.length === 0) return "";
  const lines = suggestions.map((hit) => `- ${hit.id} — ${hit.summary}`);
  return [
    `${SUGGESTION_MARKER} Skills that may fit this message (load one with skills_load if it does):`,
    ...lines,
    "Other skills can be found with skills_search.",
  ].join("\n");
}

export interface PassiveRequest { text: string; client: string; session?: string; visible?: (id: string) => boolean }

/** The suggestion block for one USER message; "" when nothing fits. The whole message and the three closest skills are logged either way. */
export async function passiveSuggestion(request: PassiveRequest, model?: Embedder): Promise<string> {
  const text = request.text.trim();
  if (!text || !labsEnabled()) return "";
  try {
    const suggestions = await suggestSkills(text, model, request.visible);
    appendRow(PASSIVE_LOG, {
      client: request.client,
      ...(request.session ? { session: request.session } : {}),
      prompt: text,
      ...(suggestions === null
        ? { warming: true }
        : { floor: minSimilarity(), hits: suggestions.map(({ id, similarity, suggested }) => ({ id, similarity: Number(similarity.toFixed(3)), suggested })) }),
    });
    return suggestions === null ? "" : composeSuggestion(suggestions);
  } catch (error) {
    console.error(`[skill-passive] no suggestion: ${(error as Error)?.message ?? error}`);
    return "";
  }
}

/**
 * Adds the suggestion to a Claude Code / Codex UserPromptSubmit answer. Other events pass unchanged.
 * The MCP `skills_search` serves these clients as a caller without a name, so the suggestion sees the same skills.
 */
export async function withSkillSuggestion(input: any, client: string, answer: any): Promise<any> {
  if (input?.hook_event_name !== "UserPromptSubmit" || typeof input?.prompt !== "string") return answer;
  const block = await passiveSuggestion({ text: input.prompt, client, session: input.session_id, visible: visibleTo("") });
  if (!block) return answer;
  const current = answer?.hookSpecificOutput?.additionalContext;
  const additionalContext = typeof current === "string" && current ? `${current}\n\n${block}` : block;
  return { ...answer, hookSpecificOutput: { ...answer?.hookSpecificOutput, hookEventName: "UserPromptSubmit", additionalContext } };
}

/** Builds the skills' vectors ahead of the first message, so it does not arrive to «warming». */
export function warmPassiveSearch(): void {
  if (!labsEnabled()) return;
  try {
    skillVectors(activeEmbedder());
  } catch (error) {
    console.error(`[skill-passive] warm-up failed: ${(error as Error)?.message ?? error}`);
  }
}
