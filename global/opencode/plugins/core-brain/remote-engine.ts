// remote-engine.ts — the Engine the plugin drives when the memory lives in the core-brain service
// (`mcp/http.mts`, routes in `mcp/memory-routes.mts`), so OpenCode no longer loads the engine itself.
//
// The four settings are read from the service and refreshed every minute, so `resolvePolicy` and the others
// stay synchronous as the Engine contract wants; `invoke` is one POST. The service may be down or not yet
// restarted (an install copies the plugin, OpenCode reloads it, and only then is the service restarted):
// until it answers, no agent is opted in, nothing is injected, and `invoke` fails with the reason — logged,
// and the session goes on (fail open). It is tried again every minute and on every `invoke`.
//
// The agent is told which kind of outage it is (USER, 2026-12-22): the first failed calls say «temporarily
// unavailable, try again in a minute, do not tell the USER yet» (no flood of warnings while the service
// restarts); after CORE_BRAIN_SERVICE_ATTEMPTS failures in a row (default 5) the error says it is down for
// good and the USER must be told. One success resets the count.

import { authorizationHeader } from "./service-token.mts";
import type { AgentPolicy, CoreMemoryRequest, CoreMemoryResult, Engine } from "./types.ts";

interface Settings {
  policies: AgentPolicy[];
  fallback: AgentPolicy;
  memoriesPerContext: number;
  compactionLearnings: boolean;
  promptLearnings: boolean;
  memoryTestSet: string | null;
}

const REFRESH_MS = 60_000;

/** Failed calls in a row before the outage is reported as permanent. */
export function attemptsBeforePermanent(): number {
  const value = Number(process.env.CORE_BRAIN_SERVICE_ATTEMPTS);
  return Number.isInteger(value) && value > 0 ? value : 5;
}

/** What the agent reads when a call could not reach the service, by how many failed in a row. */
export function unavailableMessage(failures: number, reason: string): string {
  const limit = attemptsBeforePermanent();
  if (failures >= limit) {
    return `the core-brain memory service is PERMANENTLY UNAVAILABLE (${failures} failed calls in a row: ${reason}). ` +
      "Tell the USER now: memory is off until the service is fixed (systemctl --user status core-brain-mcp).";
  }
  return `the core-brain memory service is TEMPORARILY UNAVAILABLE (${reason}); try again in one minute ` +
    `(attempt ${failures} of ${limit}). Do not tell the USER yet.`;
}

const UNKNOWN: Settings = {
  policies: [],
  fallback: { name: "", private: true, hasGlobalAccess: false, inject: false },
  memoriesPerContext: 0,
  compactionLearnings: false,
  promptLearnings: false,
  memoryTestSet: null,
};

export function serviceUrl(): string {
  return process.env.CORE_BRAIN_SERVICE_URL || `http://127.0.0.1:${process.env.CORE_BRAIN_MCP_PORT || 7130}`;
}

async function readSettings(base: string): Promise<Settings> {
  const response = await fetch(`${base}/memory/settings`, { headers: authorizationHeader(), signal: AbortSignal.timeout(5_000) });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error?.message ?? body?.error ?? `HTTP ${response.status} (a core-brain service without memory?)`);
  return body as Settings;
}

/** Waits for the first answer of the service, but never fails: without it the engine starts empty. */
export async function createRemoteEngine(base: string = serviceUrl(), log: (line: string) => void = console.error): Promise<Engine> {
  let settings: Settings | null = null;
  let lastProblem = "";
  let failures = 0;
  const refresh = async (): Promise<Settings | null> => {
    try {
      settings = await readSettings(base);
      if (lastProblem) log(`[core-brain] memory service at ${base} answers again`);
      lastProblem = "";
    } catch (error) {
      const problem = (error as Error)?.message ?? String(error);
      if (problem !== lastProblem) log(`[core-brain] memory service at ${base} unavailable: ${problem} — memory off until it answers`);
      lastProblem = problem;
    }
    return settings;
  };
  await refresh();
  const timer = setInterval(() => void refresh(), REFRESH_MS);
  (timer as { unref?: () => void }).unref?.();
  const current = (): Settings => settings ?? UNKNOWN;

  return {
    async invoke(agentName: string, request: CoreMemoryRequest): Promise<CoreMemoryResult> {
      let body: any;
      try {
        if (!settings && !(await refresh())) throw new Error(lastProblem);
        const response = await fetch(`${base}/memory/invoke`, {
          method: "POST",
          headers: { "content-type": "application/json", ...authorizationHeader() },
          body: JSON.stringify({ agent: agentName, request }),
          signal: AbortSignal.timeout(30_000),
        });
        body = await response.json();
        if (response.status === 503) throw new Error(body?.error ?? "HTTP 503");
        if (response.status === 403) throw new Error(body?.error?.message ?? "HTTP 403");
      } catch (error) {
        failures += 1;
        throw new Error(unavailableMessage(failures, (error as Error)?.message ?? String(error)));
      }
      failures = 0;
      // An error of the engine itself (a bad request, a refused write) is not an outage.
      if (body?.error) throw new Error(body.error);
      return body.result as CoreMemoryResult;
    },
    resolvePolicy: (agentName) =>
      current().policies.find((policy) => policy.name === agentName) ?? { ...current().fallback, name: agentName },
    policies: () => current().policies,
    memoriesPerContext: () => current().memoriesPerContext,
    compactionLearnings: () => current().compactionLearnings === true,
    promptLearnings: () => current().promptLearnings === true,
    memoryTestSet: () => current().memoryTestSet,
  };
}
