// update-check.mts — a newer Core Brain on npm is offered to the USER (design of 2026-12-26).
//
// The always-on service looks at npm every hour for a newer version; it never does with
// CORE_BRAIN_OFFLINE=1. Without internet it logs and waits for the next hour.
// What it found is kept in `<data root>/update-check.json`. Each main session (never a subagent) is told
// once per version, through the same two channels as the skill onboarding: the service's Claude and Codex
// hooks, and the OpenCode skill-gateway plugin. The agent asks the USER before installing and runs the
// update itself.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UPDATE_MARKER = "[core-brain:update]";
const PACKAGE = "@oesc/core-brain";
/** CORE_BRAIN_UPDATE_REGISTRY points the look at another registry (a mirror, or a test's dead port). */
const registry = () => process.env.CORE_BRAIN_UPDATE_REGISTRY || `https://registry.npmjs.org/${PACKAGE.replace("/", "%2f")}/latest`;
const CHECK_EVERY_MS = 60 * 60_000;
const REGISTRY_TIMEOUT_MS = 10_000;
const HERE = dirname(fileURLToPath(import.meta.url));

interface Found { installed: string; latest: string; checkedAt: string }

/**
 * A plain semver (with an optional pre-release or build tag). Audit 2026-12-27: the registry's version went
 * unchecked into a folder path (`mkdir` escaped the notices folder) and into the command the agent runs.
 */
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const dataRoot = () => process.env.CORE_BRAIN_HOME || join(homedir(), ".config", "core-brain");
const stateFile = () => join(dataRoot(), "update-check.json");
const toldFolder = (version: string) => join(dataRoot(), "update-notices", version);

export function installedVersion(): string {
  try {
    return readFileSync(join(HERE, "VERSION"), "utf8").trim();
  } catch {
    return "";
  }
}

async function registryLatest(): Promise<string> {
  const response = await fetch(registry(), { signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`npm answered ${response.status}`);
  const body = (await response.json()) as { version?: unknown };
  if (typeof body.version !== "string" || !SEMVER.test(body.version)) throw new Error("npm answered without a valid version");
  return body.version;
}

/** Whether version `a` is newer than `b` (numeric parts; a pre-release tag counts as its numbers). */
export function isNewer(a: string, b: string): boolean {
  const parts = (version: string) => version.split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

/** One look at npm. Never throws: without internet the last finding stays and the next hour tries again. */
export async function checkForUpdate(options: { latest?: () => Promise<string>; installed?: string } = {}): Promise<void> {
  if (process.env.CORE_BRAIN_OFFLINE === "1") return;
  const installed = options.installed ?? installedVersion();
  try {
    const latest = await (options.latest ?? registryLatest)();
    if (!SEMVER.test(latest)) throw new Error(`"${latest}" is not a version`);
    const found: Found = { installed, latest, checkedAt: new Date().toISOString() };
    mkdirSync(dataRoot(), { recursive: true });
    writeFileSync(`${stateFile()}.tmp`, JSON.stringify(found, null, 2));
    renameSync(`${stateFile()}.tmp`, stateFile());
    if (isNewer(latest, installed)) console.log(`[core-brain update] ${PACKAGE} ${latest} is out; installed ${installed}`);
  } catch (error) {
    console.log(`[core-brain update] npm not reached (${(error as Error)?.message ?? error}); trying again in an hour`);
  }
}

function readFound(): Found | null {
  try {
    const found = JSON.parse(readFileSync(stateFile(), "utf8")) as Partial<Found>;
    return typeof found.latest === "string" && SEMVER.test(found.latest) ? (found as Found) : null;
  } catch {
    return null;
  }
}

/** Claims the notice of `version` for `session`; only the first caller wins (several plugin instances run at once). */
function claim(version: string, session: string): boolean {
  const folder = toldFolder(version);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, session.replace(/[^\w.-]/g, "_"));
  try {
    closeSync(openSync(file, "wx"));
    return true;
  } catch {
    return false;
  }
}

/** The notice for one session, or "" — once per main session and version, while the version is newer. */
export function updateNotice(input: { session: string; main: boolean; installed?: string }): string {
  if (!input.main || !input.session) return "";
  try {
    const found = readFound();
    const installed = input.installed ?? installedVersion();
    if (!found || !isNewer(found.latest, installed) || !claim(found.latest, input.session)) return "";
    const command = `cd ~ && npx -y @oesc/core-brain@${found.latest} update`;
    return [
      `${UPDATE_MARKER} Core Brain ${found.latest} is out; this machine has ${installed}.`,
      "Tell the USER, in their language, and ask whether they want you to install it now.",
      `If they say yes, run \`${command}\` in a shell and tell them how it went.`,
      "Keep the `cd ~`: inside a folder whose package.json is core-brain's, npx answers \"core-brain: not found\".",
      "If your permissions block the command, or it fails for lack of permission, do not work around it:",
      `show the error and give the USER this line to paste in their own terminal, outside the agent: ${command}`,
    ].join("\n");
  } catch (error) {
    console.error(`[core-brain update] notice failed: ${(error as Error)?.message ?? error}`);
    return "";
  }
}

/** The service's clock: one look now, then one every hour. */
export function startUpdateCheck(): void {
  void checkForUpdate();
  setInterval(() => void checkForUpdate(), CHECK_EVERY_MS).unref();
}
