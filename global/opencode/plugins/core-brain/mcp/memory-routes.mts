// The memory engine over HTTP, for the clients that no longer load it themselves (the OpenCode plugin,
// Claude Code's hooks). Loopback only, like the rest of `http.mts`, which checks host and origin first.
//
//   GET  /memory/settings  → { policies, fallback, memoriesPerContext, compactionLearnings, promptLearnings, memoryTestSet }
//   POST /memory/invoke    { agent, request } → { result } | { error }
//
// The agent's name comes from the client, which reads it from its own trusted session: the engine's
// identity rule (never a tool input) is kept by the clients, and any local process could already open the
// store's files. The engine is created on the first request, so a server that only serves skills never
// pays for it; a broken configuration answers every request with the same error instead of crashing.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Engine } from "../types.ts";

let engine: Engine | null = null;
let engineError: string | null = null;

async function engineOrError(): Promise<Engine | null> {
  if (engine || engineError) return engine;
  try {
    // Imported on the first memory request: a server that only serves skills never loads the engine's code.
    const { createEngine } = await import("../store.ts");
    engine = createEngine();
  } catch (error) {
    engineError = (error as Error)?.message ?? String(error);
    console.error(`[core-brain mcp] memory engine: ${engineError}`);
  }
  return engine;
}

function send(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function body(request: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export async function memoryRoute(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const memory = await engineOrError();
  if (!memory) return send(response, 503, { error: `memory engine unavailable: ${engineError}` });
  try {
    if (request.url === "/memory/settings" && request.method === "GET") {
      return send(response, 200, {
        policies: memory.policies(),
        fallback: memory.resolvePolicy("\u0000no-such-agent"),
        memoriesPerContext: memory.memoriesPerContext(),
        compactionLearnings: memory.compactionLearnings(),
        promptLearnings: memory.promptLearnings(),
        memoryTestSet: memory.memoryTestSet(),
      });
    }
    if (request.url === "/memory/invoke" && request.method === "POST") {
      const { agent, request: memoryRequest } = await body(request);
      if (typeof agent !== "string" || !agent || typeof memoryRequest !== "object" || !memoryRequest) {
        return send(response, 400, { error: "expected { agent, request }" });
      }
      return send(response, 200, { result: await memory.invoke(agent, memoryRequest) });
    }
    return send(response, 404, { error: "no such memory route" });
  } catch (error) {
    return send(response, 200, { error: (error as Error)?.message ?? String(error) });
  }
}
