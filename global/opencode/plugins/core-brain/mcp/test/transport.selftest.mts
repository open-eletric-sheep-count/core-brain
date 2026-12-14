#!/usr/bin/env node
// Layer-A transport self-test for the core-brain MCP server (spec §10).
// Spawns mcp/server.js, speaks newline-delimited JSON-RPC 2.0 and asserts the
// tool surface, the isolation refusal and the JSON-RPC error codes.
// Zero dependencies.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "..", "server.js");
const root = mkdtempSync(join(tmpdir(), "core-brain-mcp-selftest."));

let pass = 0;
let fail = 0;
const line = (ok, text) => {
  const n = pass + fail + 1;
  if (ok) { pass += 1; console.log(`PASS ${n} ${text}`); }
  else { fail += 1; console.log(`FAIL ${n} ${text}`); }
};

// D4: the child process is put on the deterministic offline fixture so it
// never downloads a model (the env route exists exactly for this child).
const FIXTURE_DIR = join(HERE, "..", "..", "test", "fixtures");
const child = spawn("node", [SERVER], {
  env: {
    ...process.env,
    CORE_BRAIN_HOME: root,
    CORE_BRAIN_EMBEDDER: process.env.CORE_BRAIN_EMBEDDER || "fixture",
    CORE_BRAIN_FIXTURE_DIR: FIXTURE_DIR,
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let buffer = "";
const queue = [];
child.stdout.on("data", (chunk) => {
  buffer += String(chunk);
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const raw = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (raw === "") continue;
    const waiter = queue.shift();
    if (waiter) waiter(JSON.parse(raw));
  }
});
const stderrChunks = [];
child.stderr.on("data", (chunk) => stderrChunks.push(String(chunk)));

let nextId = 0;
const request = (method, params) => {
  nextId += 1;
  const payload = { jsonrpc: "2.0", id: nextId, method, params: params ?? {} };
  const reply = new Promise((resolve) => queue.push(resolve));
  child.stdin.write(`${JSON.stringify(payload)}\n`);
  return reply;
};
const callTool = (name, args) => request("tools/call", { name, arguments: args ?? {} });
const resultText = (reply) => reply?.result?.content?.[0]?.text;

try {
  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "cli", version: "2.0.21" },
  });
  line(init?.result?.protocolVersion === "2025-11-25", "initialize echoes the requested protocolVersion");
  line(init?.result?.serverInfo?.name === "core-brain", "initialize reports serverInfo.name = core-brain");
  line(init?.result?.capabilities?.tools !== undefined, "initialize advertises capabilities.tools");

  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const afterNotify = await request("tools/list", {});
  line(afterNotify?.id === 2 && afterNotify?.result !== undefined, "notifications/initialized produced no response");

  const tools = afterNotify?.result?.tools ?? [];
  const names = tools.map((tool) => tool.name).sort();
  line(
    JSON.stringify(names) === JSON.stringify(["core_doctor", "core_help", "core_recall", "core_receipt", "core_status"]),
    `tools/list advertises exactly the four safe tools plus core_help: ${names.join(", ")}`,
  );
  line(tools.every((tool) => tool.inputSchema?.type === "object" && tool.inputSchema?.additionalProperties === false), "every tool inputSchema is a closed object");

  // D3 — the async seam must NOT reorder responses: two requests written
  // back-to-back must answer in the order they were written.
  const pA = request("tools/call", { name: "core_status", arguments: {} });
  const pB = request("tools/call", { name: "core_status", arguments: {} });
  const [rA, rB] = await Promise.all([pA, pB]);
  line(
    rA?.id === 3 && rB?.id === 4,
    `two back-to-back requests answer in order (ids ${rA?.id}/${rB?.id}, expected 3/4)`,
  );

  // House rule (2026-12-13): short descriptions that point at core_help; the detail lives in help.
  const flat = (text) => String(text ?? "").replace(/\s+/g, " ");
  for (const tool of tools) {
    const description = String(tool.description ?? "");
    const pointsAtHelp = tool.name === "core_help" || description.endsWith("Run core_help for details.");
    line(pointsAtHelp && description.length < 200, `${tool.name} description is short (${description.length} < 200) and points at core_help`);
  }
  const recallTool = tools.find((tool) => tool.name === "core_recall") ?? {};
  line(
    /global namespace only/.test(String(recallTool.description ?? "")) && /core_memory/.test(String(recallTool.description ?? "")),
    "core_recall description still says global namespace only and names core_memory",
  );

  const helpUsage = resultText(await callTool("core_help", {}));
  line(
    ["core_recall", "core_status", "core_doctor", "core_receipt", "core_help", "Topics:"].every((word) => helpUsage.includes(word)) &&
      helpUsage.split("\n").length < 25,
    "core_help with no topic lists every tool and the topics in under 25 lines",
  );
  // No rule lost: every sentence of the OLD long descriptions is now in its help topic.
  const OLD_DESCRIPTIONS = {
    core_recall: [
      "Recall memories from the global namespace with a hybrid BM25 + vector search fused by RRF (the cross-encoder reranker is OFF by default; switch it on with CORE_BRAIN_RERANKER=ms-marco).",
      "global namespace only — this is not an agent view; per-agent recall goes through the `core_memory` tool.",
    ],
    core_status: [
      "Per-namespace counts (records/retired/retrievals), storage root, config path, embedder and dim — counts and metadata only, never memory text.",
    ],
    core_doctor: ["Runs the store's health checks and reports each with an id, ok flag and detail."],
    core_receipt: ["Counted report of what memory stored and retrieved — counters only"],
  };
  for (const [topic, sentences] of Object.entries(OLD_DESCRIPTIONS)) {
    const body = flat(resultText(await callTool("core_help", { topic })));
    line(sentences.every((sentence) => body.includes(sentence)), `core_help ${topic} carries the old description verbatim`);
  }
  line(flat(resultText(await callTool("core_help", { topic: "scope" }))).includes("core_memory"), "core_help scope names core_memory");
  const unknownTopic = resultText(await callTool("core_help", { topic: "nope" }));
  line(unknownTopic.startsWith(helpUsage) && unknownTopic.endsWith('(no topic called "nope")'), "core_help with an unknown topic answers the usage + (no topic called ...)");
  line((await callTool("core_help", { topic: 3 }))?.error?.code === -32602, "core_help refuses a non-string topic with -32602");

  const recall = await callTool("core_recall", { query: "x" });
  line(JSON.stringify(JSON.parse(resultText(recall)).scanned) === JSON.stringify(["global"]), "core_recall scans only the global namespace");

  const recallFrom = await callTool("core_recall", { from: "agent:CB_BETA" });
  line(recallFrom?.error?.code === -32602, "core_recall refuses the 'from' argument with -32602");
  line(
    /global namespace only/.test(recallFrom?.error?.message ?? "") && String(recallFrom?.error?.message ?? "").endsWith("— core_help core_recall"),
    "the 'from' refusal explains itself and ends with — core_help core_recall",
  );
  const badLimit = await callTool("core_recall", { limit: 0 });
  line(String(badLimit?.error?.message ?? "").endsWith("— core_help core_recall"), "a bad limit refusal ends with — core_help core_recall");

  const doctor = JSON.parse(resultText(await callTool("core_doctor", {})));
  const doctorIds = (doctor.checks ?? []).map((check) => check.id);
  line(
    JSON.stringify(doctorIds) === JSON.stringify(["config-rows", "embedder-dim", "store-writable", "vector-record-pairing", "vector-dimension"]),
    "core_doctor runs the five checks in order",
  );

  const status = JSON.parse(resultText(await callTool("core_status", {})));
  line(
    typeof status.storageRoot === "string" && typeof status.configPath === "string" && typeof status.embedder === "string" &&
      typeof status.dim === "number" && Array.isArray(status.namespaces) && typeof status.totals === "object",
    "core_status returns the documented counters shape",
  );
  line(!resultText(await callTool("core_status", {})).includes("text"), "core_status never returns memory text");

  const receipt = JSON.parse(resultText(await callTool("core_receipt", {})));
  line(
    typeof receipt.stored === "number" && typeof receipt.retrieved === "number" && typeof receipt.hits === "number" && Array.isArray(receipt.byNamespace),
    "core_receipt returns the documented counters shape",
  );

  line(
    (await callTool("core_admin", { action: "export" }))?.error?.code === -32602,
    "core_admin is NOT on the MCP surface (Unknown tool, -32602)",
  );
  const unknownTool = await callTool("no_such_tool", {});
  line(unknownTool?.error?.code === -32602 && /core_help/.test(unknownTool?.error?.message ?? ""), "unknown tool is refused with -32602 and points at core_help");
  line((await request("no/such/method", {}))?.error?.code === -32601, "unknown method is refused with -32601");
  child.stdin.write("this is not json\n");
  const parseError = await new Promise((resolve) => queue.push(resolve));
  line(parseError?.error?.code === -32700, "an unparsable line answers -32700");
} catch (error) {
  fail += 1;
  console.log(`FAIL probe crashed: ${error && error.message ? error.message : error}`);
} finally {
  child.kill();
  if (fail > 0) process.stderr.write(stderrChunks.join(""));
  rmSync(root, { recursive: true, force: true });
}

console.log("");
console.log(`${pass}/${pass + fail} lines PASS`);
process.exit(fail === 0 ? 0 : 1);
