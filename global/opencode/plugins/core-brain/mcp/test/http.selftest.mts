#!/usr/bin/env node
// Self-test of the HTTP server: a copy of the two plugins in a disposable home, with its own skills.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { onClaudeHook } from "../../../skill-usage/rules.mts";
import { createRemoteEngine } from "../../remote-engine.ts";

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
// The passive search (skill-gateway/passive.mts) reads the model and the Labs switch from core-brain.
cpSync(join(PLUGINS, "core-brain", "engine"), join(home, "plugins", "core-brain", "engine"), { recursive: true });
cpSync(join(PLUGINS, "core-brain", "labs.mts"), join(home, "plugins", "core-brain", "labs.mts"));
cpSync(join(PLUGINS, "core-brain", "update-check.mts"), join(home, "plugins", "core-brain", "update-check.mts"));
cpSync(join(PLUGINS, "core-brain", "key-change.mts"), join(home, "plugins", "core-brain", "key-change.mts"));
cpSync(join(PLUGINS, "core-brain", "service-token.mts"), join(home, "plugins", "core-brain", "service-token.mts"));
cpSync(join(PLUGINS, "core-brain", "engine-home.ts"), join(home, "plugins", "core-brain", "engine-home.ts"));
writeFileSync(join(home, "plugins", "skill-gateway", "config.json"),
  JSON.stringify({ sources: ["~/skills"], skills: { "mail-secret": { agents: ["MAILER"] } } }));
skill("pdf-tools", "Extract text from a pdf.");
skill("mail-secret", "Sort the mail in a pdf.");

mkdirSync(join(home, ".config", "core-brain"), { recursive: true });
const tokenPath = join(home, ".config", "core-brain", "service-token");
writeFileSync(tokenPath, "first-key\n", { mode: 0o600 });
let key = "first-key";
writeFileSync(join(home, ".config", "core-brain", "update-check.json"),
  JSON.stringify({ installed: "1.0.0", latest: "99.0.0", checkedAt: new Date().toISOString() }));

const child = spawn(process.execPath, [join(home, "plugins", "core-brain", "mcp", "http.mts")], {
  env: { ...process.env, HOME: home, CORE_BRAIN_HOME: join(home, ".config", "core-brain"), CORE_BRAIN_MCP_PORT: String(PORT),
    CORE_BRAIN_UPDATE_REGISTRY: "http://127.0.0.1:9/never" }, stdio: ["ignore", "pipe", "inherit"],
});

/** Plain http, because fetch does not let a test choose the Host header. */
const send = (body: string, headers: Record<string, string> = {}, method = "POST", path = "/mcp", port = PORT) =>
  new Promise<{ status: number; body: any }>((done, reject) => {
    const call = httpRequest({ host: "127.0.0.1", port, path, method, headers: { authorization: `Bearer ${key}`, ...headers } }, (answer) => {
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
  const recorded = JSON.parse(readFileSync(join(home, ".config", "core-brain", "engine.json"), "utf8"));
  check(recorded.dir === join(home, "plugins", "core-brain"), "the service records where its engine is (engine.json)");
  const tools = (await rpc("tools/list")).result.tools.map((row: { name: string }) => row.name);
  check(tools.join() === "skills_search,skills_load,skills_help", "the three skill tools are listed");
  const onSkills = async (method: string, params: object = {}) =>
    (await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), {}, "POST", "/mcp/skills")).body;
  const skillTools = (await onSkills("tools/list")).result.tools.map((row: { name: string }) => row.name);
  check(skillTools.join() === "skills_search,skills_load,skills_help", "/mcp/skills lists only the skill tools");
  const viaSkills = await onSkills("tools/call", { name: "skills_search", arguments: { query: "pdf" } });
  check(/pdf-tools/.test(viaSkills.result?.content?.[0]?.text ?? ""), "/mcp/skills answers a search");
  check((await onSkills("tools/call", { name: "core_memory", arguments: {} })).error?.code === -32602, "/mcp/skills refuses a memory call");
  const searchLog = join(home, ".config", "core-brain", "logs", "skill-search.jsonl");
  const logged = existsSync(searchLog) ? readFileSync(searchLog, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const lastSearch = logged.at(-1);
  check(lastSearch?.client === "unknown" && lastSearch?.query === "pdf" && lastSearch?.hits?.[0]?.id === "pdf-tools" && lastSearch.hits[0].points > 0,
    "a search is logged with its client, query and scored hits");
  const codexTools =(await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), {}, "POST", "/mcp/codex")).body;
  check(codexTools.result.tools.some((row: { name: string }) => row.name === "skills_search"), "/mcp/codex lists the skill tools");
  const codexHook = await send(JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "hi" }), {}, "POST", "/hook/codex/memory");
  check(codexHook.status === 200 && JSON.stringify(codexHook.body) === "{}", "/hook/codex/memory without a session answers empty");
  const prompt = (session: string, extra: Record<string, string> = {}) => send(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: session, prompt: "hi", ...extra }), {}, "POST", "/hook/codex/memory");
  const told = (answer: { body: any }) => String(answer.body?.hookSpecificOutput?.additionalContext ?? "");
  check(told(await prompt("upd-1")).includes("[core-brain:update] Core Brain 99.0.0 is out"), "a main session hears that a newer version is out");
  check(!told(await prompt("upd-1")).includes("[core-brain:update]"), "and hears it only once");
  check(!told(await prompt("upd-2", { agent_id: "sub" })).includes("[core-brain:update]"), "a subagent never hears it");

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
  utimesSync(join(home, ".config", "core-brain", "skills-index.json"), old, old);
  check(/brand-new/.test(await tool("skills_search", { query: "giraffe" })), "an old index is rebuilt: the new skill appears");

  check((await rpc("tools/call", { name: "nope" })).error.code === -32602, "an unknown tool is refused");
  check((await rpc("nope")).error.code === -32601, "an unknown method is refused");
  check((await send("{")).status === 400, "broken JSON gets 400");
  check((await send("", {}, "GET")).status === 405, "GET gets 405");
  check((await send("{}", { host: "evil.example" })).status === 403, "another Host is refused");
  check((await send("{}", { origin: "https://evil.example" })).status === 403, "another Origin is refused");

  const keyless = await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), { authorization: "" });
  check(keyless.status === 403 && /reset-token/.test(keyless.body?.error?.message ?? ""), "a call without the key is refused and told how to make a new one");
  const refusal = String(keyless.body?.error?.message ?? "");
  check(/ask the USER to restart/i.test(refusal) && /OpenCode/.test(refusal) && /Claude Code/.test(refusal) &&
    refusal.search(/restart/i) < refusal.search(/reset-token/), "the refusal asks the USER to restart the session first, before any new key");
  check((await send("{}", { authorization: "Bearer wrong-key" })).status === 403, "a call with a wrong key is refused");
  check((await send("", { authorization: "" }, "GET", "/memory/settings")).status === 403, "the memory routes ask for the key too");
  check((await send("{}", { authorization: "" }, "POST", "/hook/claude/memory")).status === 403, "the hooks ask for the key too");
  writeFileSync(tokenPath, "second-key\n");
  check((await send("{}", { authorization: "Bearer first-key" })).status === 403, "after a new key, the old one is refused");
  key = "second-key";
  check((await rpc("ping")).result !== undefined, "and the new one works without a restart");

  const engineLog: string[] = [];
  process.env.CORE_BRAIN_HOME = join(home, ".config", "core-brain");
  await createRemoteEngine(`http://127.0.0.1:${PORT}`, (line) => engineLog.push(line));
  check(!engineLog.some((line) => /reset-token/.test(line)), "OpenCode's memory client sends the key");
  process.env.CORE_BRAIN_HOME = join(home, "no-key-here");
  await createRemoteEngine(`http://127.0.0.1:${PORT}`, (line) => engineLog.push(line));
  check(engineLog.some((line) => /reset-token/.test(line)), "and without it, its log says how to make a new one");
  delete process.env.CORE_BRAIN_HOME;

  const hook = (body: object) => send(JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s1", ...body }), {}, "POST", "/hook/claude");
  const loadLog = join(home, ".config", "core-brain", "logs", "skill-load.jsonl");
  check(!existsSync(loadLog), "a load through Claude Code's MCP call is left to its hook (no session there)");
  await hook({ tool_name: "mcp__core-brain__skills_search", tool_input: { query: "pdf" } });
  check(!existsSync(loadLog), "a search does not enter the load log");
  const answer = await hook({ tool_name: "mcp__core-brain__skills_load", tool_input: { skill: "pdf-tools" } });
  await hook({ tool_name: "Skill", tool_input: { skill: "mail-secret" } });
  const lines = readFileSync(loadLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  check(lines.length === 2 && lines[0].skill === "pdf-tools" && lines[0].session === "s1" && lines[0].client === "claude"
    && lines[0].via === "skills_load" && lines[1].via === "Skill", "each load enters the load log once, with its tool");
  check(answer.status === 200 && JSON.stringify(answer.body) === "{}", "and nothing is said before the time");
  const ask = (prompt: string) => send(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s1", prompt }), {}, "POST", "/hook/claude/memory");
  const passive = join(home, ".config", "core-brain", "logs", "skill-passive.jsonl");
  const labsOff = await ask("review the animations");
  check(labsOff.status === 200 && !existsSync(passive), "with Labs off, the passive search does nothing (no log)");
  const messages = readFileSync(join(home, ".config", "core-brain", "logs", "messages.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const claudeMessages = messages.filter((row) => row.client === "claude");
  check(messages.some((row) => row.client === "codex") && claudeMessages.length === 1 && claudeMessages[0].session === "s1"
    && !JSON.stringify(messages).includes("review"),
    "every message is logged, Labs or not, without its text");
  const memoryConfig = join(home, ".config", "core-brain", "config.json");
  mkdirSync(join(home, ".config", "core-brain"), { recursive: true });
  const policy = existsSync(memoryConfig) ? JSON.parse(readFileSync(memoryConfig, "utf8")) : {};
  writeFileSync(memoryConfig, JSON.stringify({ ...policy, labs: true }));
  const labsOn = await ask("review the animation timing");
  check(labsOn.status === 200 && existsSync(passive) && readFileSync(passive, "utf8").includes("review the animation timing"),
    "with Labs on, the message is logged by the passive search");
  writeFileSync(memoryConfig, JSON.stringify(policy));

  // The clock, without waiting half an hour. A Read does not touch the diary.
  const at = (minutes: number, tool: string, extra: object = {}) =>
    JSON.stringify(onClaudeHook({ hook_event_name: "PostToolUse", session_id: "clock", tool_name: tool, tool_input: {}, ...extra }, minutes * 60_000 + 1e12));
  const due = (text: string) => /Skills are searchable/.test(text);
  check(!due(at(0, "Read")) && !due(at(29, "Read")), "no reminder in the first half hour");
  check(!due(at(31, "Read", { agent_id: "sub" })), "a subagent is not reminded");
  check(due(at(31, "Read")), "after half an hour without skills, the reminder");
  check(!due(at(32, "Read")) && !due(at(60, "Read")), "once per half hour");
  check(!due(at(60, "mcp__core-brain__skills_search")) && !due(at(89, "Read")) && due(at(91, "Read")), "a search restarts the clock");

  // systemd holds the port between restarts and hands it over (LISTEN_FDS): nobody else can take it meanwhile.
  const activator = "/usr/bin/systemd-socket-activate";
  if (existsSync(activator)) {
    const held = PORT + 1;
    const activated = spawn(activator, ["-l", `127.0.0.1:${held}`, process.execPath, join(home, "plugins", "core-brain", "mcp", "http.mts")], {
      env: { ...process.env, HOME: home, CORE_BRAIN_HOME: join(home, ".config", "core-brain"), CORE_BRAIN_MCP_PORT: String(held),
        CORE_BRAIN_UPDATE_REGISTRY: "http://127.0.0.1:9/never" }, stdio: ["ignore", "ignore", "pipe"],
    });
    try {
      await new Promise<void>((ready) => activated.stderr.on("data", (chunk) => { if (/Listening on/.test(String(chunk))) ready(); }));
      const answer = await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), {}, "POST", "/mcp", held).catch(() => ({ status: 0 }));
      check(answer.status === 200, "a port handed over by systemd is served (socket activation)");
    } finally {
      activated.kill();
    }
  } else {
    console.log("SKIP socket activation: no systemd-socket-activate on this machine");
  }
} finally {
  child.kill();
  rmSync(home, { recursive: true, force: true });
}
console.log(failed === 0 ? "http: all passed" : `http: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
