#!/usr/bin/env node
// Self-test of the HTTP server: a copy of the two plugins in a disposable home, with its own skills.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { onClaudeHook } from "../../../skill-usage/rules.mts";

const PLUGINS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const home = mkdtempSync(join(tmpdir(), "core-brain-http-selftest."));
const PORT = 20000 + (process.pid % 20000);
let failed = 0;
const check = (ok: boolean, text: string) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${text}`);
};

const skill = (id: string, description: string) => {
  mkdirSync(join(home, "skills", id), { recursive: true });
  writeFileSync(join(home, "skills", id, "SKILL.md"), `---\nname: ${id}\ndescription: ${description}\n---\nBody of ${id}.\n`);
};
mkdirSync(join(home, "plugins", "core-brain"), { recursive: true });
cpSync(join(PLUGINS, "skill-gateway"), join(home, "plugins", "skill-gateway"), { recursive: true });
cpSync(join(PLUGINS, "skill-usage"), join(home, "plugins", "skill-usage"), { recursive: true });
cpSync(join(PLUGINS, "core-brain", "mcp"), join(home, "plugins", "core-brain", "mcp"), { recursive: true });
writeFileSync(join(home, "plugins", "skill-gateway", "config.json"),
  JSON.stringify({ sources: ["~/skills"], skills: { "mail-secret": { agents: ["SECRETARY"] } } }));
skill("pdf-tools", "Extract text from a pdf.");
skill("mail-secret", "Sort the mail in a pdf.");

const child = spawn(process.execPath, [join(home, "plugins", "core-brain", "mcp", "http.mts")], {
  env: { ...process.env, HOME: home, CORE_BRAIN_MCP_PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"],
});

/** Plain http, because fetch does not let a test choose the Host header. */
const send = (body: string, headers: Record<string, string> = {}, method = "POST", path = "/mcp") =>
  new Promise<{ status: number; body: any }>((done, reject) => {
    const call = httpRequest({ host: "127.0.0.1", port: PORT, path, method, headers }, (answer) => {
      let text = "";
      answer.on("data", (chunk) => { text += chunk; });
      answer.on("end", () => done({ status: answer.statusCode ?? 0, body: text ? JSON.parse(text) : null }));
    });
    call.on("error", reject);
    call.end(body);
  });
const rpc = async (method: string, params: object = {}) =>
  (await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }))).body;
const tool = async (name: string, args: object = {}) => {
  const answer = await rpc("tools/call", { name, arguments: args });
  return String(answer.result?.content?.[0]?.text ?? JSON.stringify(answer.error));
};

try {
  await new Promise<void>((ready, reject) => {
    child.stdout.once("data", () => ready());
    child.once("exit", () => reject(new Error("the server ended before it was ready")));
  });

  const hello = await rpc("initialize", { protocolVersion: "2025-06-18" });
  check(hello.result.protocolVersion === "2025-06-18" && /skills_search/.test(hello.result.instructions), "initialize carries the instructions");
  check((await send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).status === 202, "a notification gets 202");
  const tools = (await rpc("tools/list")).result.tools.map((row: { name: string }) => row.name);
  check(tools.join() === "skills_search,skills_load,skills_help", "the three tools are listed");

  const first = await tool("skills_search", { query: "pdf" });
  check(/pdf-tools/.test(first), "a search builds the missing index and finds the skill");
  check(!/mail-secret/.test(first), "a skill kept for a named agent is not found");
  check(/no skill called/.test(await tool("skills_load", { skill: "mail-secret" })), "and cannot be loaded");
  const loaded = await tool("skills_load", { skill: "pdf-tools" });
  check(/Body of pdf-tools/.test(loaded) && loaded.includes(join(home, "skills", "pdf-tools")), "load returns the whole skill and its folder");

  check(/needs "skill"/.test(await tool("skills_load", { name: "pdf-tools" })), "a wrong parameter is answered with the right one");

  skill("brand-new", "Draw a giraffe.");
  check(/nothing matches/.test(await tool("skills_search", { query: "giraffe" })), "a fresh index is not rebuilt");
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(home, ".local", "state", "opencode", "skills-index.json"), old, old);
  check(/brand-new/.test(await tool("skills_search", { query: "giraffe" })), "an old index is rebuilt: the new skill appears");

  check((await rpc("tools/call", { name: "nope" })).error.code === -32602, "an unknown tool is refused");
  check((await rpc("nope")).error.code === -32601, "an unknown method is refused");
  check((await send("{")).status === 400, "broken JSON gets 400");
  check((await send("", {}, "GET")).status === 405, "GET gets 405");
  check((await send("{}", { host: "evil.example" })).status === 403, "another Host is refused");
  check((await send("{}", { origin: "https://evil.example" })).status === 403, "another Origin is refused");

  const hook = (body: object) => send(JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s1", ...body }), {}, "POST", "/hook/claude");
  const diary = join(home, ".local", "state", "opencode", "skill-usage.jsonl");
  await hook({ tool_name: "mcp__core-brain__skills_search", tool_input: { query: "pdf" } });
  check(!existsSync(diary), "a search does not enter the diary");
  const answer = await hook({ tool_name: "mcp__core-brain__skills_load", tool_input: { skill: "pdf-tools" } });
  const lines = readFileSync(diary, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  check(lines.length === 1 && lines[0].skill === "pdf-tools" && lines[0].session === "s1", "a loaded skill enters the diary once");
  check(answer.status === 200 && JSON.stringify(answer.body) === "{}", "and nothing is said before the time");

  // The clock, without waiting half an hour. A Read does not touch the diary.
  const at = (minutes: number, tool: string, extra: object = {}) =>
    JSON.stringify(onClaudeHook({ hook_event_name: "PostToolUse", session_id: "clock", tool_name: tool, tool_input: {}, ...extra }, minutes * 60_000 + 1e12));
  const due = (text: string) => /Skills are searchable/.test(text);
  check(!due(at(0, "Read")) && !due(at(29, "Read")), "no reminder in the first half hour");
  check(!due(at(31, "Read", { agent_id: "sub" })), "a subagent is not reminded");
  check(due(at(31, "Read")), "after half an hour without skills, the reminder");
  check(!due(at(32, "Read")) && !due(at(60, "Read")), "once per half hour");
  check(!due(at(60, "mcp__core-brain__skills_search")) && !due(at(89, "Read")) && due(at(91, "Read")), "a search restarts the clock");
} finally {
  child.kill();
  rmSync(home, { recursive: true, force: true });
}
console.log(failed === 0 ? "http: all passed" : `http: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
