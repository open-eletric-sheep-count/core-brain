// Onboarding of skills that have no search-questions.txt yet (USER, 2026-12-25). A main session, never a
// subagent, asks the USER ONE question; on «start» it launches a background worker (a subagent) that
// takes 5 skills at a time (the service's training rests by itself, see skill-vectors.mts), while the main session
// that said «start» (and only it) sees the progress every 10%; any other main session hears once that the
// installation runs elsewhere. A skill that sits only in a client's home folder is reported once. The
// wording the USER sees comes from the `skill-onboarding` skill's templates; this module only decides
// which template, for whom and with which values.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { index, INDEX_FILE } from "./skill-gateway.mts";
import { QUESTIONS_FILE } from "./skill-vectors.mts";

export const NOTICE_MARKER = "[skill-onboarding]";
export const BATCH_SIZE = 5;
/** A worker that has not asked for work this long is reported to the main session as stalled. */
const STALL_MS = 30 * 60_000;
const HOME_SKILL_FOLDERS = [[".claude", "skills"], [".agents", "skills"], [".codex", "skills"]];
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(dirname(INDEX_FILE), "skill-onboarding.json");
const LOCK_FILE = `${STATE_FILE}.lock`;
/** A lock older than this was left by a process that died; it is taken over. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3_000;
/** The installed Core Brain version, shown under the logo; written by `npm run build`. */
function version(): string {
  try {
    return readFileSync(join(HERE, "..", "core-brain", "VERSION"), "utf8").trim() || "unknown";
  } catch {
    return "unknown";
  }
}

/** Run in a shell, so it works in any session, even one whose tool list predates this version. */
export const COMMAND = `node ${join(HERE, "onboarding-cli.mts")}`;

const PHASES = ["new", "working", "later", "done"] as const;
type Phase = (typeof PHASES)[number];
interface State {
  phase: Phase;
  total: number;
  batch: string[];
  workerAt: number;
  stallReported: boolean;
  reportedStep: number;
  doneReported: boolean;
  skipped: { id: string; reason: string }[];
  pendingWhenQuiet: number;
  homeReported: string[];
  /** The session that said «start»: only it sees the progress and the end. */
  owner: string;
  /** Sessions already told that the installation runs in another session. */
  elsewhereReported: string[];
}
interface Skill { id: string; path: string }

function load(): State {
  const fresh: State = {
    phase: "new", total: 0, batch: [], workerAt: 0, stallReported: false,
    reportedStep: 0, doneReported: false, skipped: [], pendingWhenQuiet: 0, homeReported: [],
    owner: "", elsewhereReported: [],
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

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Every read-change-write of the state runs under one lock file created with O_EXCL, so two sessions
 * answering at the same instant cannot both start a worker, and a notice cannot overwrite a «start».
 */
function locked<T>(work: () => T): T {
  mkdirSync(dirname(LOCK_FILE), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(LOCK_FILE, "wx"));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() - lockAge() > LOCK_STALE_MS) unlinkSafe();
      else if (Date.now() > deadline) throw new Error("the onboarding state is busy: try again");
      else pause(20);
    }
  }
  try {
    return work();
  } finally {
    unlinkSafe();
  }
}

function lockAge(): number {
  try {
    return statSync(LOCK_FILE).mtimeMs;
  } catch {
    return Date.now();
  }
}

function unlinkSafe(): void {
  try {
    unlinkSync(LOCK_FILE);
  } catch {
    // already gone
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
    `version: ${version()}`,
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

const ownedBy = (state: State, session: string) => !state.owner || state.owner === session;

/** A session that did not start the installation hears once that another one runs it, with no numbers. */
function elsewhere(state: State, session: string): string {
  if (state.elsewhereReported.includes(session)) return "";
  state.elsewhereReported.push(session);
  return block("ELSEWHERE", {});
}

function workingNotice(state: State, left: number, now: number, session: string): string {
  if (left === 0) {
    state.phase = "done";
    state.pendingWhenQuiet = 0;
    if (state.doneReported || !ownedBy(state, session)) return "";
    state.doneReported = true;
    return block("DONE", { total: state.total, skipped: state.skipped.map((skip) => `${skip.id} (${skip.reason})`).join("; ") || "none" });
  }
  if (now - state.workerAt >= STALL_MS && !state.stallReported) {
    state.stallReported = true;
    return block("STALLED", { installed: state.total - left, total: state.total });
  }
  return ownedBy(state, session) ? progress(state, left) : elsewhere(state, session);
}

function questionNotice(state: State, left: number, session: string): string {
  if (left === 0) {
    if (state.phase !== "done" || state.doneReported || !ownedBy(state, session)) return "";
    state.doneReported = true;
    return block("DONE", { total: state.total, skipped: state.skipped.map((skip) => `${skip.id} (${skip.reason})`).join("; ") || "none" });
  }
  if (state.phase === "new") return block("ASK", { pending: left });
  if (left <= state.pendingWhenQuiet) return "";
  return block("ASK_NEW", { added: left - state.pendingWhenQuiet, pending: left });
}

/** What a main session's next message carries about onboarding; "" when there is nothing to say. */
export function onboardingNotice(input: { session: string; main: boolean; now?: number }): string {
  if (!input.main || !input.session) return "";
  try {
    const now = input.now ?? Date.now();
    return locked(() => {
      const state = load();
      const left = pending(state).length;
      const main = state.phase === "working" ? workingNotice(state, left, now, input.session) : questionNotice(state, left, input.session);
      const blocks = main ? [main] : [];
      const strays = homeOnly(state.homeReported);
      if (strays.length > 0) {
        blocks.push(block("HOME_SKILL", { skills: strays.map((stray) => `${stray.id} (${stray.folder})`).join("; ") }));
        state.homeReported.push(...strays.map((stray) => stray.id));
      }
      save(state);
      return notice(blocks);
    });
  } catch (error) {
    console.error(`[skill-onboarding] notice failed: ${(error as Error)?.message ?? error}`);
    return "";
  }
}

function start(state: State, left: number, now: number, session: string): string {
  if (left === 0) return "Every skill is installed: nothing to do.";
  if (state.phase === "working" && now - state.workerAt < STALL_MS) {
    return [
      "The installation is already running, started from another session: do NOT launch another worker.",
      "Tell the USER with the ELSEWHERE template.",
    ].join("\n");
  }
  Object.assign(state, { phase: "working", total: left, batch: [], workerAt: now, stallReported: false, reportedStep: 0, doneReported: false, owner: session, elsewhereReported: [] });
  return [
    `Launch ONE background subagent now to install ${left} skills (do not do it in this conversation).`,
    "Give it this brief: «Load the skill `skill-onboarding` with skills_load and follow its section",
    `\"The worker\": run \`${COMMAND} next\` in the shell until it says done.»`,
    `Then tell the USER with the STARTED template, and keep checking with \`${COMMAND} status\``,
    "every few minutes, as the skill says.",
  ].join("\n");
}

function next(state: State, left: Skill[], now: number): string {
  state.workerAt = now;
  state.stallReported = false;
  if (state.phase !== "working") return "There is no installation running: stop.";
  const open = new Set(left.map((skill) => skill.id));
  const unfinished = state.batch.filter((id) => open.has(id));
  if (unfinished.length > 0) return handOut(left.filter((skill) => unfinished.includes(skill.id)), left.length, "Finish these first");
  if (left.length === 0) return "done: every skill is installed. Stop.";
  const batch = left.slice(0, BATCH_SIZE);
  Object.assign(state, { batch: batch.map((skill) => skill.id) });
  return handOut(batch, left.length, "Install these now");
}

function handOut(batch: Skill[], left: number, lead: string): string {
  return [`${lead} (${left} left in all), as the skill \`skill-onboarding\` says:`, ...batch.map((skill) => `- ${skill.id}: ${dirname(skill.path)}`)].join("\n");
}

/**
 * The answers: `start` (the USER said yes), `later` (not now), and from the worker `next` (the next
 * batch) and `skip` (skills it could not write); `status` is the progress.
 */
export function answerOnboarding(input: { answer: string; session?: string; now?: number; skills?: string[]; reason?: string }): string {
  return locked(() => answerLocked(input));
}

function answerLocked(input: { answer: string; session?: string; now?: number; skills?: string[]; reason?: string }): string {
  const now = input.now ?? Date.now();
  const session = input.session ?? "";
  const state = load();
  const left = pending(state);
  let reply: string;
  switch (input.answer) {
    case "start":
      reply = start(state, left.length, now, session);
      break;
    case "later":
      Object.assign(state, { phase: "later", pendingWhenQuiet: left.length });
      reply = "Noted: no more questions until new skills arrive. Tell the USER with the LATER template.";
      break;
    case "next":
      reply = next(state, left, now);
      break;
    case "skip": {
      const ids = (input.skills ?? []).map(String);
      state.skipped.push(...ids.map((id) => ({ id, reason: input.reason || "could not be written" })));
      reply = `Skipped and kept for the final report: ${ids.join(", ")}. Go on with next.`;
      break;
    }
    case "status": {
      if (state.phase === "working" && !ownedBy(state, session)) {
        reply = "The installation runs in another session: nothing to show here.";
        break;
      }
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
