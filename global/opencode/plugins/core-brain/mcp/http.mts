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
// Zero dependencies. The port is CORE_BRAIN_MCP_PORT (default 7130).

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { onClaudeHook } from "../../skill-usage/rules.mts";
import { callSkillTool, INSTRUCTIONS, SKILL_TOOLS } from "../../skill-gateway/tools.mts";
import { memoryRoute } from "./memory-routes.mts";
import { callMemoryTool, memoryTool, onClaudeMemoryHook } from "./claude-memory.mts";
import { callChangelogTool, changelogTools, onClaudeChangelogHook } from "./claude-changelog.mts";
import { callCrontabTool, crontabTools } from "./crontab-tools.mts";

const PORT = Number(process.env.CORE_BRAIN_MCP_PORT || 7130);
const LOOPBACK = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

function fail(code: number, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}

async function handle(method: string, params: Record<string, any>): Promise<object> {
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
        text = params.name === "core_memory"
          ? await callMemoryTool(params.arguments ?? {})
          : await callChangelogTool(String(params.name), params.arguments ?? {}) ??
            await callCrontabTool(String(params.name), params.arguments ?? {}) ??
            await callSkillTool(String(params.name), params.arguments ?? {});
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
  if (request.url?.startsWith("/memory/")) return memoryRoute(request, response);
  // /hook/claude takes what Claude Code sends after each tool (a hook of type "http") and answers it.
  const hooks = ["/hook/claude", "/hook/claude/memory", "/hook/claude/changelog"];
  if (request.url !== "/mcp" && !hooks.includes(request.url ?? "")) {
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
  if (request.url === "/hook/claude/memory") return reply(response, 200, await onClaudeMemoryHook(message));
  // /hook/claude/changelog: what changed in the tools, for Claude Code (claude-changelog.mts).
  if (request.url === "/hook/claude/changelog") return reply(response, 200, await onClaudeChangelogHook(message));
  if (typeof message?.method !== "string") {
    return reply(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
  }
  if (message.id === undefined) return reply(response, 202); // a notification: nothing to answer

  try {
    reply(response, 200, { jsonrpc: "2.0", id: message.id, result: await handle(message.method, message.params ?? {}) });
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
server.listen(PORT, "127.0.0.1", () => {
  console.log(`[core-brain mcp] http://127.0.0.1:${PORT}/mcp`);
  // The clock of the schedules lives here, because this is what is always on. After `listen`: a second
  // copy of the server, which cannot take the port, must not start a second clock.
  import("../../crontab/index.ts")
    .then(({ startClock }) => startClock("service"))
    .catch((error) => console.error(`[core-brain mcp] no clock: ${error?.message ?? error}`));
});
