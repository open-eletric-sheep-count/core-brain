// The skills' installation from a shell: `start` | `later` (the USER's answer), `next` | `skip` (the
// background worker) and `status`. A shell exists in every session; an MCP tool added after a session
// connected does not (measured 2026-12-25: open Claude sessions never saw a new core-brain tool).
import { answerOnboarding } from "./skill-onboarding.mts";

const USAGE = "usage: onboarding-cli.mts start | later | next | status | skip <skill-id>... [--reason <why>]";
const [answer, ...rest] = process.argv.slice(2);
const at = rest.indexOf("--reason");
const reason = at >= 0 ? rest.slice(at + 1).join(" ") : undefined;
const skills = at >= 0 ? rest.slice(0, at) : rest;

if (!answer || answer === "help" || answer === "--help") {
  console.log(USAGE);
  process.exit(answer ? 0 : 2);
}
try {
  const session = process.env.CLAUDE_CODE_SESSION_ID || process.env.OPENCODE_SESSION_ID || "";
  console.log(answerOnboarding({ answer, session, skills, reason }));
} catch (error) {
  console.error(`${(error as Error).message}\n${USAGE}`);
  process.exit(2);
}
