// The active skill search by words AND meaning (USER, 2026-12-25). Each skill's vector is kept in
// skills.db beside the index and recomputed only when the MD5 of its text changes, so a restart loads
// them instead of running the model 100 times. Each skill's points mix its word score (scaled to the
// best word hit) with the cosine of its meaning, so an exact name still wins and a question in other
// words (or another language) finds the skill too. Nothing here fails a search: without the model,
// the answer is the word ranking alone.
//
// The search is trained (USER, 2026-12-25): an answer «the right skill was X» moves X's vector toward
// the question and pushes a wrong winner away. The learned shift is stored apart from the description's
// vector, so rewriting a description keeps what was learned. A skill that ships search-questions.txt
// (one question per line) is trained on them by itself, on the CPU, in the background: when it first
// appears and whenever that file changes, so a new skill never starts behind the trained ones.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createConfiguredEmbedder, type Embedder } from "../core-brain/engine/embedder.ts";
import { findSkills, index, INDEX_FILE, type Hit, type Skill } from "./skill-gateway.mts";

export const VECTORS_FILE = join(dirname(INDEX_FILE), "skills.db");
/**
 * How much the words weigh against the meaning. Measured on 535 questions (2026-12-25): 0.3 gave the
 * expected skill first 75.5% of the time (words alone 68.8%, meaning alone 61.7%, rank fusion 70.7%).
 */
const WORD_WEIGHT = 0.3;
/**
 * Training steps, measured on 535 questions with a 5-way split over 1 to 10 passes (2026-12-25): steps
 * of 0.2/0.05/0.1 peaked at 2 passes and then fell below no training (71.8% at 10); these smaller ones
 * rose steadily to 77.4% (no training: 75.5%) and stayed there.
 */
const STEP_TOWARD = 0.05;
const STEP_CONFIRM = 0.01;
const STEP_AWAY = 0.02;
/** Passes over a skill's own questions; the same measure levelled off at 8. */
const AUTO_PASSES = 8;
export const QUESTIONS_FILE = "search-questions.txt";

type Vector = number[];
interface Face { base: Vector; shift: Vector }
interface Stored { faces: Map<string, Face>; stamp: number; model: string }
export interface Lesson { query: string; correct: string; before: string | null }
interface Pending { id: string; questions: string[]; md5: string }

let defaultEmbedder: Embedder | null = null;
let stored: Stored | null = null;
let training: Promise<void> = Promise.resolve();

const textOf = (skill: Skill) => `${skill.id.replace(/[-_]/g, " ")}: ${skill.description}`;
const md5 = (text: string) => createHash("md5").update(text).digest("hex");
const cosine = (a: Vector, b: Vector) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const plus = (a: Vector, b: Vector, k = 1) => a.map((value, i) => value + k * b[i]);
const unit = (v: Vector) => { const length = Math.hypot(...v) || 1; return v.map((value) => value / length); };
const faceOf = (face: Face) => unit(plus(face.base, face.shift));
const indexStamp = () => (existsSync(INDEX_FILE) ? statSync(INDEX_FILE).mtimeMs : 0);
const modelOf = (embedder?: Embedder) => embedder ?? (defaultEmbedder ??= createConfiguredEmbedder());

function open(): DatabaseSync {
  const db = new DatabaseSync(VECTORS_FILE);
  db.exec("CREATE TABLE IF NOT EXISTS skill_vectors (id TEXT PRIMARY KEY, md5 TEXT NOT NULL, model TEXT NOT NULL, vec TEXT NOT NULL)");
  const columns = db.prepare("PRAGMA table_info(skill_vectors)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "shift")) db.exec("ALTER TABLE skill_vectors ADD COLUMN shift TEXT");
  if (!columns.some((column) => column.name === "questions_md5")) db.exec("ALTER TABLE skill_vectors ADD COLUMN questions_md5 TEXT");
  return db;
}

function questionsOf(skill: Skill): { questions: string[]; md5: string } | null {
  const file = join(dirname(skill.path), QUESTIONS_FILE);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  return { questions: text.split("\n").map((line) => line.trim()).filter(Boolean), md5: md5(text) };
}

/**
 * Brings skills.db in line with the index: embeds the new and changed skills, drops the removed ones,
 * and returns the skills whose own questions are new or changed.
 */
async function sync(skills: Skill[], embedder: Embedder): Promise<{ faces: Map<string, Face>; pending: Pending[] }> {
  const db = open();
  try {
    const rows = db.prepare("SELECT id, md5, model, vec, shift, questions_md5 FROM skill_vectors").all() as
      { id: string; md5: string; model: string; vec: string; shift: string | null; questions_md5: string | null }[];
    const known = new Map(rows.map((row) => [row.id, row]));
    const faces = new Map<string, Face>();
    const pending: Pending[] = [];
    const upsert = db.prepare("INSERT OR REPLACE INTO skill_vectors (id, md5, model, vec, shift, questions_md5) VALUES (?, ?, ?, ?, ?, ?)");
    for (const skill of skills) {
      const text = textOf(skill);
      const hash = md5(text);
      const row = known.get(skill.id);
      const sameModel = row?.model === embedder.id;
      const base = row && sameModel && row.md5 === hash ? JSON.parse(row.vec) : await embedder.embed(text);
      const shift = sameModel && row?.shift ? JSON.parse(row.shift) : base.map(() => 0);
      const trainedOn = sameModel ? row?.questions_md5 ?? null : null;
      if (!row || !sameModel || row.md5 !== hash) upsert.run(skill.id, hash, embedder.id, JSON.stringify(base), JSON.stringify(shift), trainedOn);
      faces.set(skill.id, { base, shift });
      const own = questionsOf(skill);
      if (own && own.md5 !== trainedOn) pending.push({ id: skill.id, ...own });
    }
    const remove = db.prepare("DELETE FROM skill_vectors WHERE id = ?");
    for (const id of known.keys()) if (!faces.has(id)) remove.run(id);
    return { faces, pending };
  } finally {
    db.close();
  }
}

async function skillFaces(embedder: Embedder): Promise<Map<string, Face>> {
  const stamp = indexStamp();
  if (stored && stored.stamp === stamp && stored.model === embedder.id) return stored.faces;
  const { faces, pending } = await sync(index(), embedder);
  stored = { faces, stamp, model: embedder.id };
  if (pending.length > 0) training = training.then(() => trainOwnQuestions(pending, embedder));
  return faces;
}

/** Resolves when the background training of skills' own questions has finished. */
export function trainingDone(): Promise<void> {
  return training;
}

async function trainOwnQuestions(pending: Pending[], embedder: Embedder): Promise<void> {
  try {
    const lessons = pending.flatMap((skill) => skill.questions.map((query) => ({ query, correct: skill.id })));
    await train(lessons, AUTO_PASSES, embedder);
    const db = open();
    try {
      const save = db.prepare("UPDATE skill_vectors SET questions_md5 = ? WHERE id = ?");
      for (const skill of pending) save.run(skill.md5, skill.id);
    } finally {
      db.close();
    }
  } catch (error) {
    console.error(`[skill-vectors] training on the skills' own questions failed: ${(error as Error)?.message ?? error}`);
  }
}

/** Each skill's word score, scaled to the best word hit. */
function wordScores(query: string, visible: (id: string) => boolean): Map<string, number> {
  const byWords = findSkills(query, Number.MAX_SAFE_INTEGER, visible);
  const best = byWords[0]?.points || 1;
  return new Map(byWords.map((hit) => [hit.skill.id, hit.points / best]));
}

function rank(words: Map<string, number>, question: Vector, faces: Map<string, Face>, visible: (id: string) => boolean): [string, number][] {
  return [...faces.entries()]
    .filter(([id]) => visible(id))
    .map(([id, face]): [string, number] => [id, WORD_WEIGHT * (words.get(id) ?? 0) + (1 - WORD_WEIGHT) * cosine(question, faceOf(face))])
    .sort((a, b) => b[1] - a[1]);
}

/**
 * The skills that fit a question, by words and meaning. `embedder` is for tests; the service uses
 * core-brain's configured multilingual model.
 */
export async function searchSkills(
  query: string | null | undefined,
  limit = 10,
  visible: (id: string) => boolean = () => true,
  embedder?: Embedder,
): Promise<Hit[]> {
  const text = String(query ?? "").trim();
  if (!text) return findSkills(query, limit, visible);
  try {
    const model = modelOf(embedder);
    const faces = await skillFaces(model);
    const skills = new Map(index().map((skill) => [skill.id, skill]));
    return rank(wordScores(text, visible), await model.embed(text), faces, visible)
      .filter(([id]) => skills.has(id))
      .slice(0, limit)
      .map(([id, points]) => ({ skill: skills.get(id)!, points: Math.round(points * 10000) }));
  } catch (error) {
    console.error(`[skill-vectors] search by meaning unavailable, words only: ${(error as Error)?.message ?? error}`);
    return findSkills(query, limit, visible);
  }
}

/**
 * Training answers: each `correct` is the skill its question should have found. It moves toward the
 * question (a small step when it already came first, a bigger one when it lost) and the skill that won
 * instead moves away. The questions are embedded once and every pass runs in memory; the shifts are
 * written at the end. Returns what the search put first for each answer, before the first pass.
 */
async function train(answers: { query: string; correct: string }[], passes: number, embedder: Embedder): Promise<Lesson[]> {
  const faces = await skillFaces(embedder);
  for (const answer of answers) {
    if (!faces.has(answer.correct)) throw new Error(`learnSkill: there is no skill '${answer.correct}' in the index`);
  }
  const prepared = [];
  for (const answer of answers) {
    prepared.push({ ...answer, question: await embedder.embed(answer.query), words: wordScores(answer.query, () => true) });
  }
  const lessons: Lesson[] = [];
  const changed = new Set<string>();
  for (let pass = 0; pass < passes; pass += 1) {
    for (const lesson of prepared) {
      const before = rank(lesson.words, lesson.question, faces, () => true)[0]?.[0] ?? null;
      if (pass === 0) lessons.push({ query: lesson.query, correct: lesson.correct, before });
      const toward = (id: string, step: number) => {
        const face = faces.get(id)!;
        face.shift = plus(face.shift, plus(lesson.question, faceOf(face), -1), step);
        changed.add(id);
      };
      toward(lesson.correct, before === lesson.correct ? STEP_CONFIRM : STEP_TOWARD);
      if (before && before !== lesson.correct) toward(before, -STEP_AWAY);
    }
  }
  const db = open();
  try {
    const save = db.prepare("UPDATE skill_vectors SET shift = ? WHERE id = ?");
    for (const id of changed) save.run(JSON.stringify(faces.get(id)!.shift), id);
  } finally {
    db.close();
  }
  return lessons;
}

/** One training answer: `correct` is the skill the question should have found. */
export async function learnSkill(query: string, correct: string, embedder?: Embedder): Promise<Lesson> {
  const [lesson] = await train([{ query, correct }], 1, modelOf(embedder));
  return lesson;
}
