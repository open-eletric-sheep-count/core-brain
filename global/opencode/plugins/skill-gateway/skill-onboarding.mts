// Onboarding of skills that have no search-questions.txt yet (USER, 2026-12-25). A main session, never a
// subagent, asks the USER ONE question; on «start» it launches a background worker (a subagent) that
// takes 5 skills at a time, with a pause between batches so the machine rests, while the main session
// shows the progress every 10%. A skill that sits only in a client's home folder is reported once. The
// wording the USER sees comes from the `skill-onboarding` skill's templates; this module only decides
// which template, for whom and with which values.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { index, INDEX_FILE } from "./skill-gateway.mts";
import { QUESTIONS_FILE } from "./skill-vectors.mts";

export const NOTICE_MARKER = "[skill-onboarding]";
export const BATCH_SIZE = 5;
/** Default pause between batches; `skillsOnboardingPauseSeconds` in this plugin's config.json changes it. */
const DEFAULT_PAUSE_SECONDS = 60;
/** A worker that has not asked for work this long is reported to the main session as stalled. */
const STALL_MS = 30 * 60_000;
const HOME_SKILL_FOLDERS = [[".claude", "skills"], [".agents", "skills"], [".codex", "skills"]];
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(dirname(INDEX_FILE), "skill-onboarding.json");
/** Run in a shell, so it works in any session, even one whose tool list predates this version. */
export const COMMAND = `node ${join(HERE, "onboarding-cli.mts")}`;

const PHASES = ["new", "working", "later", "done"] as const;
type Phase = (typeof PHASES)[number];
interface State {
  phase: Phase;
  total: number;
  batch: string[];
  batchDoneAt: number | null;
  workerAt: number;
  stallReported: boolean;
  reportedStep: number;
  doneReported: boolean;
  skipped: { id: string; reason: string }[];
  pendingWhenQuiet: number;
  homeReported: string[];
}
interface Skill { id: string; path: string }

function load(): State {
  const fresh: State = {
    phase: "new", total: 0, batch: [], batchDoneAt: null, workerAt: 0, stallReported: false,
    reportedStep: 0, doneReported: false, skipped: [], pendingWhenQuiet: 0, homeReported: [],
  };
  try {
    const saved = { ...fresh, ...JSON.parse(readFileSync(STATE_FILE, "utf8")) };
    return PHASES.includes(saved.phase) ? saved : { ...saved, phase: "new" };
  } catch {
    return fresh;
  }
}

function save(state: State): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  const draft = `${STATE_FILE}.${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(draft, STATE_FILE);
}

function pauseSeconds(): number {
  try {
    const value = JSON.parse(readFileSync(join(HERE, "config.json"), "utf8")).skillsOnboardingPauseSeconds;
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_PAUSE_SECONDS;
  } catch {
    return DEFAULT_PAUSE_SECONDS;
  }
}

/** Skills still without their questions, leaving out the ones the worker could not write. */
function pending(state: State): Skill[] {
  const skipped = new Set(state.skipped.map((skip) => skip.id));
  return (index() as Skill[])
    .filter((skill) => !skipped.has(skill.id) && !existsSync(join(dirname(skill.path), QUESTIONS_FILE)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function homeOnly(reported: string[]): { id: string; folder: string }[] {
  const known = new Set((index() as Skill[]).map((skill) => skill.id));
  const home = process.env.HOME || homedir();
  const found: { id: string; folder: string }[] = [];
  for (const parts of HOME_SKILL_FOLDERS) {
    const root = join(home, ...parts);
    if (!existsSync(root)) continue;
    for (const id of readdirSync(root)) {
      const folder = join(root, id);
      if (known.has(id) || reported.includes(id) || !existsSync(join(folder, "SKILL.md"))) continue;
      found.push({ id, folder });
    }
  }
  return found;
}

function block(template: string, values: Record<string, string | number>): string {
  return [`template: ${template}`, ...Object.entries(values).map(([key, value]) => `${key}: ${value}`)].join("\n");
}

function notice(blocks: string[]): string {
  if (blocks.length === 0) return "";
  return [
    `${NOTICE_MARKER} Core Brain needs this main session for the skills' installation. Load the skill`,
    "`skill-onboarding` with skills_load, show the USER each template named below exactly as that skill",
    "writes it, filled with these values and in the USER's language, and follow what the skill says next.",
    `command: ${COMMAND}`,
    ...blocks,
  ].join("\n\n");
}

const percentDone = (state: State, left: number) => (state.total > 0 ? Math.floor(((state.total - left) / state.total) * 100) : 100);

/** The PROGRESS block when the work crossed a new 10% step since the last one shown, else "". */
function progress(state: State, left: number): string {
  const step = Math.floor(percentDone(state, left) / 10);
  if (step <= state.reportedStep || step >= 10) return "";
  state.reportedStep = step;
  return block("PROGRESS", { percent: step * 10, installed: state.total - left, total: state.total });
}

function workingNotice(state: State, left: number, now: number): string {
  if (left === 0) {
    state.phase = "done";
    state.pendingWhenQuiet = 0;
    if (state.doneReported) return "";
    state.doneReported = true;
    return block("DONE", { total: state.total, skipped: state.skipped.map((skip) => `${skip.id} (${skip.reason})`).join("; ") || "none" });
  }
  if (now - state.workerAt >= STALL_MS && !state.stallReported) {
    state.stallReported = true;
    return block("STALLED", { installed: state.total - left, total: state.total });
  }
  return progress(state, left);
}

function questionNotice(state: State, left: number): string {
  if (left === 0) return "";
  if (state.phase === "new") return block("ASK", { pending: left });
  if (left <= state.pendingWhenQuiet) return "";
  return block("ASK_NEW", { added: left - state.pendingWhenQuiet, pending: left });
}

/** What a main session's next message carries about onboarding; "" when there is nothing to say. */
export function onboardingNotice(input: { session: string; main: boolean; now?: number }): string {
  if (!input.main || !input.session) return "";
  try {
    const now = input.now ?? Date.now();
    const state = load();
    const left = pending(state).length;
    const main = state.phase === "working" ? workingNotice(state, left, now) : questionNotice(state, left);
    const blocks = main ? [main] : [];
    const strays = homeOnly(state.homeReported);
    if (strays.length > 0) {
      blocks.push(block("HOME_SKILL", { skills: strays.map((stray) => `${stray.id} (${stray.folder})`).join("; ") }));
      state.homeReported.push(...strays.map((stray) => stray.id));
    }
    save(state);
    return notice(blocks);
  } catch (error) {
    console.error(`[skill-onboarding] notice failed: ${(error as Error)?.message ?? error}`);
    return "";
  }
}

function start(state: State, left: number, now: number): string {
  if (left === 0) return "Every skill is installed: nothing to do.";
  Object.assign(state, { phase: "working", total: left, batch: [], batchDoneAt: null, workerAt: now, stallReported: false, reportedStep: 0, doneReported: false });
  return [
    `Launch ONE background subagent now to install ${left} skills (do not do it in this conversation).`,
    "Give it this brief: «Load the skill `skill-onboarding` with skills_load and follow its section",
    `\"The worker\": run \`${COMMAND} next\` in the shell until it says done.»`,
    `Then tell the USER with the STARTED template, and keep checking with \`${COMMAND} status\``,
    "every few minutes, as the skill says.",
  ].join("\n");
}

function next(state: State, left: Skill[], now: number, pause: number): string {
  state.workerAt = now;
  state.stallReported = false;
  if (state.phase !== "working") return "There is no installation running: stop.";
  const open = new Set(left.map((skill) => skill.id));
  const unfinished = state.batch.filter((id) => open.has(id));
  if (unfinished.length > 0) return handOut(left.filter((skill) => unfinished.includes(skill.id)), left.length, "Finish these first");
  if (left.length === 0) return "done: every skill is installed. Stop.";
  if (state.batch.length > 0) {
    state.batchDoneAt ??= now;
    const wait = Math.ceil((state.batchDoneAt + pause * 1000 - now) / 1000);
    if (wait > 0) return `Batch finished. wait ${wait} seconds (the machine rests), then call next again.`;
  }
  const batch = left.slice(0, BATCH_SIZE);
  Object.assign(state, { batch: batch.map((skill) => skill.id), batchDoneAt: null });
  return handOut(batch, left.length, "Install these now");
}

function handOut(batch: Skill[], left: number, lead: string): string {
  return [`${lead} (${left} left in all), as the skill \`skill-onboarding\` says:`, ...batch.map((skill) => `- ${skill.id}: ${dirname(skill.path)}`)].join("\n");
}

/**
 * The answers: `start` (the USER said yes), `later` (not now), and from the worker `next` (the next
 * batch, or how long to wait) and `skip` (skills it could not write); `status` is the progress.
 */
export function answerOnboarding(input: { answer: string; now?: number; pauseSeconds?: number; skills?: string[]; reason?: string }): string {
  const now = input.now ?? Date.now();
  const state = load();
  const left = pending(state);
  let reply: string;
  switch (input.answer) {
    case "start":
      reply = start(state, left.length, now);
      break;
    case "later":
      Object.assign(state, { phase: "later", pendingWhenQuiet: left.length });
      reply = "Noted: no more questions until new skills arrive. Tell the USER with the LATER template.";
      break;
    case "next":
      reply = next(state, left, now, input.pauseSeconds ?? pauseSeconds());
      break;
    case "skip": {
      const ids = (input.skills ?? []).map(String);
      state.skipped.push(...ids.map((id) => ({ id, reason: input.reason || "could not be written" })));
      reply = `Skipped and kept for the final report: ${ids.join(", ")}. Go on with next.`;
      break;
    }
    case "status": {
      const percent = state.phase === "working" ? percentDone(state, left.length) : 100;
      const shown = state.phase === "working" ? progress(state, left.length) : "";
      reply = `${percent}% installed (${state.total - left.length} of ${state.total}).${shown ? `\nShow the USER:\n${shown}` : " Nothing new to show."}`;
      break;
    }
    default:
      throw new Error(`onboarding: the answer must be start, later, next, skip or status, not "${input.answer}"`);
  }
  save(state);
  return reply;
}
