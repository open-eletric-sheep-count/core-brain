// core-brain over HTTP — one server, always on, for every CLI (OpenCode, Claude Code, …).
//
// The logic lives behind this server and each CLI keeps only a thin shell: a client that speaks MCP needs
// nothing but the address. It serves the skill tools, and the memory engine under /memory/*: loaded once
// here, it no longer starts inside every OpenCode process (1.6 s and about 1 GB each). It also serves the
// changelog feeds to Claude Code (claude-changelog.mts).
//
// It also keeps the clock of the `crontab` plugin, which then ticks with every CLI closed.
//
// Streamable HTTP without sessions: every POST is answered with plain JSON, and nothing is pushed. It
// listens on the loopback only and refuses requests a web page could send (DNS rebinding, cross-origin).
// The loopback is shared by every user of the machine, so each request must also carry the owner's key
// (service-token.mts).
// Zero dependencies. The port is CORE_BRAIN_MCP_PORT (default 7130). Under systemd the port is held by
// core-brain-mcp.socket and handed over here, so it is never free for another user while the service restarts.

import "./low-priority.mts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { onClaudeHook } from "../../skill-usage/rules.mts";
import { callSkillTool, INSTRUCTIONS, SKILL_TOOLS } from "../../skill-gateway/tools.mts";
import { memoryRoute } from "./memory-routes.mts";
import { callMemoryTool, memoryTool, onClaudeMemoryHook } from "./claude-memory.mts";
import { callCodexMemoryTool, onCodexMemoryHook } from "./codex-memory.mts";
import { callChangelogTool, changelogTools, onClaudeChangelogHook } from "./claude-changelog.mts";
import { callCrontabTool, crontabTools } from "./crontab-tools.mts";
import { warmPassiveSearch, withSkillSuggestion } from "../../skill-gateway/passive.mts";
import { onboardingNotice } from "../../skill-gateway/skill-onboarding.mts";
import { startUpdateCheck, updateNotice } from "../update-check.mts";
import { type Client, keyChangeNotice } from "../key-change.mts";
import { trainNewQuestions } from "../../skill-gateway/skill-vectors.mts";
import { carriesToken, RESET_HINT } from "../service-token.mts";
import { recordEngineHome } from "../engine-home.ts";

/** How often the service looks for new search-questions.txt files to train on. */
const TRAIN_EVERY_MS = 30_000;

/** Adds the skill-onboarding, update and key-change notices to a main session's message; a Claude subagent's input has an agent_id. */
function withOnboarding(input: any, answer: any, client: Client): any {
  if (input?.hook_event_name !== "UserPromptSubmit") return answer;
  const who = { session: String(input?.session_id ?? ""), main: !input?.agent_id };
  const notice = [onboardingNotice(who), updateNotice(who), keyChangeNotice({ ...who, client })].filter(Boolean).join("\n\n");
  if (!notice) return answer;
  const current = answer?.hookSpecificOutput?.additionalContext;
  const additionalContext = typeof current === "string" && current ? `${current}\n\n${notice}` : notice;
  return { ...answer, hookSpecificOutput: { ...answer?.hookSpecificOutput, hookEventName: "UserPromptSubmit", additionalContext } };
}
import { logHookMessage } from "../../skill-gateway/skill-gateway.mts";

const PORT = Number(process.env.CORE_BRAIN_MCP_PORT || 7130);
const LOOPBACK = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

function fail(code: number, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}

/** `/mcp/skills` serves only the skill tools; `/mcp/codex` serves them all, with `core_memory` as the Codex agent. */
async function handle(method: string, params: Record<string, any>, surface = "/mcp"): Promise<object> {
  const skillsOnly = surface === "/mcp/skills";
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        serverInfo: { name: "core-brain", version: "0.1.0" },
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
      };
    case "ping":
      return {};
    case "tools/list": {
      if (skillsOnly) return { tools: SKILL_TOOLS };
      const memory = await memoryTool().catch((error) => {
        console.error(`[core-brain mcp] core_memory not listed: ${error?.message ?? error}`);
        return null;
      });
      const changelog = await changelogTools().catch((error) => {
        console.error(`[core-brain mcp] changelog tools not listed: ${error?.message ?? error}`);
        return [];
      });
      return { tools: [...SKILL_TOOLS, ...(memory ? [memory] : []), ...changelog, ...(await crontabTools())] };
    }
    case "tools/call": {
      let text: string | null;
      try {
        const client = surface === "/mcp/codex" ? "codex" : surface === "/mcp/skills" ? "unknown" : "claude";
        text = skillsOnly ? await callSkillTool(String(params.name), params.arguments ?? {}, "", client) : params.name === "core_memory"
          ? await (surface === "/mcp/codex" ? callCodexMemoryTool : callMemoryTool)(params.arguments ?? {})
          : await callChangelogTool(String(params.name), params.arguments ?? {}) ??
            await callCrontabTool(String(params.name), params.arguments ?? {}) ??
            await callSkillTool(String(params.name), params.arguments ?? {}, "", client);
      } catch (error) {
        return { content: [{ type: "text", text: `ERROR: ${(error as Error)?.message ?? error}` }], isError: true };
      }
      if (text === null) throw fail(-32602, `Unknown tool: ${params.name}`);
      return { content: [{ type: "text", text }] };
    }
    default:
      throw fail(-32601, `Method not found: ${method}`);
  }
}

function reply(response: ServerResponse, status: number, body?: object): void {
  if (!body) return void response.writeHead(status).end();
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const origin = request.headers.origin;
  if (!LOOPBACK.test(request.headers.host ?? "") || (origin && !LOOPBACK.test(origin.replace(/^https?:\/\//, "")))) {
    return reply(response, 403);
  }
  if (!carriesToken(request.headers.authorization)) {
    return reply(response, 403, { jsonrpc: "2.0", id: null, error: { code: -32001, message: RESET_HINT } });
  }
  if (request.url?.startsWith("/memory/")) return memoryRoute(request, response);
  // /hook/claude takes what Claude Code sends after each tool (a hook of type "http") and answers it.
  const hooks = ["/hook/claude", "/hook/claude/memory", "/hook/claude/changelog", "/hook/codex/memory"];
  const surfaces = ["/mcp", "/mcp/skills", "/mcp/codex"];
  if (!surfaces.includes(request.url ?? "") && !hooks.includes(request.url ?? "")) {
    return reply(response, 404);
  }
  if (request.method !== "POST") return reply(response, 405);

  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  let message: any;
  try {
    message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return reply(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  if (request.url === "/hook/claude") return reply(response, 200, onClaudeHook(message));
  // /hook/claude/memory: the memory's hooks for Claude Code (claude-memory.mts).
  if (request.url === "/hook/claude/memory") {
    logHookMessage(message, "claude");
    return reply(response, 200, withOnboarding(message, await withSkillSuggestion(message, "claude", await onClaudeMemoryHook(message)), "claude"));
  }
  // /hook/claude/changelog: what changed in the tools, for Claude Code (claude-changelog.mts).
  if (request.url === "/hook/claude/changelog") return reply(response, 200, await onClaudeChangelogHook(message));
  if (request.url === "/hook/codex/memory") {
    logHookMessage(message, "codex");
    return reply(response, 200, withOnboarding(message, await withSkillSuggestion(message, "codex", await onCodexMemoryHook(message)), "codex"));
  }
  if (typeof message?.method !== "string") {
    return reply(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
  }
  if (message.id === undefined) return reply(response, 202); // a notification: nothing to answer

  try {
    reply(response, 200, { jsonrpc: "2.0", id: message.id, result: await handle(message.method, message.params ?? {}, request.url) });
  } catch (error) {
    const { code, message: text } = error as { code?: number; message?: string };
    reply(response, 200, { jsonrpc: "2.0", id: message.id, error: { code: Number(code) || -32603, message: String(text) } });
  }
}

const server = createServer((request, response) => {
  serve(request, response).catch((error) => {
    console.error(`[core-brain mcp] ${error?.message ?? error}`);
    if (!response.headersSent) reply(response, 500);
  });
});
server.on("error", (error) => {
  console.error(`[core-brain mcp] cannot listen on 127.0.0.1:${PORT}: ${error.message}`);
  process.exit(1);
});
/** systemd's socket activation: the first inherited descriptor is 3, and LISTEN_PID names its receiver. */
const handedOver = process.env.LISTEN_FDS === "1" && process.env.LISTEN_PID === String(process.pid);
const address = handedOver ? { fd: 3 } : { port: PORT, host: "127.0.0.1" };
server.listen(address, () => {
  console.log(`[core-brain mcp] http://127.0.0.1:${PORT}/mcp${handedOver ? " (socket held by systemd)" : ""}`);
  // The clock of the schedules lives here, because this is what is always on. After `listen`: a second
  // copy of the server, which cannot take the port, must not start a second clock.
  import("../../crontab/index.ts")
    .then(({ startClock }) => startClock("service"))
    .catch((error) => console.error(`[core-brain mcp] no clock: ${error?.message ?? error}`));
  recordEngineHome();
  warmPassiveSearch();
  trainOnTimer();
  startUpdateCheck();
});

/** Trains new search-questions.txt files as they appear, not only when a search happens to come. */
function trainOnTimer(): void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    trainNewQuestions()
      .catch((error) => console.error(`[core-brain mcp] skill training skipped: ${error?.message ?? error}`))
      .finally(() => { running = false; });
  };
  setInterval(tick, TRAIN_EVERY_MS).unref();
}
