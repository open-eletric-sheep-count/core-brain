// core-brain MCP server — stdio transport, zero runtime dependencies.
// `server.js` beside it only imports this file, so the MCP command written in existing installs
// (`node …/mcp/server.js`) keeps working.
import { serveStdio } from "./jsonrpc.js";
import { createEngine } from "../store.ts";
import type { CoreMemoryRequest } from "../types.ts";

const engine = createEngine();
const ADMIN = "core-brain-admin"; // fixed identity; unlisted => default policy
const DEBUG = process.env.CORE_BRAIN_DEBUG === "1";

/** The arguments of a tool call, as the client sent them. */
type Args = Record<string, unknown>;

/** Build an Error carrying a numeric .code so the jsonrpc catch can use it. */
function fail(code: number, message: string): Error & { code: number } {
  return Object.assign(new Error(message), { code });
}

// ---------------------------------------------------------------------------
// TOOL DEFINITIONS
// ---------------------------------------------------------------------------

// House rule (USER, 2026-12-13): a tool listing carries a SHORT description that ends by
// pointing at `core_help`; the detail that used to sit in the description lives in HELP_TOPICS,
// served on request, so a session does not pay for documentation it did not ask for.

const HELP = `core-brain MCP — read-only observability over the memory store (no agent identity here).

Tools
  core_recall   { query?, limit? }  search the GLOBAL namespace only
  core_status   { ns? }             per-namespace counts and store metadata, never memory text
  core_doctor   {}                  the store's health checks
  core_receipt  { ns?, days? }      counted report of what was stored and retrieved
  core_help     { topic? }          this text, or the detail of one topic

Topics: core_recall · core_status · core_doctor · core_receipt · scope

Per-agent memory (store, recall, forget, episodes, dreams) is NOT here: it is the \`core_memory\`
plugin tool, which knows the calling agent from its session.`;

const HELP_TOPICS: Record<string, string> = {
  core_recall: `core_recall { query?, limit? }

Recall memories from the global namespace with a hybrid BM25 + vector search fused by RRF (the
cross-encoder reranker is OFF by default; switch it on with CORE_BRAIN_RERANKER=ms-marco).
global namespace only — this is not an agent view; per-agent recall goes through the \`core_memory\` tool.

- query: text to rank against (string). Omit it to list the most recently updated records.
- limit: maximum results (integer > 0).
- A 'from' argument is refused: this tool reads the global namespace only.
The answer reports \`scanned\` (always ["global"]) and the ranking mode used.`,
  core_status: `core_status { ns? }

Per-namespace counts (records/retired/retrievals), storage root, config path, embedder and dim —
counts and metadata only, never memory text.

- ns: restrict the report to one namespace (string), e.g. "global" or "agent:<NAME>".`,
  core_doctor: `core_doctor {}

Runs the store's health checks and reports each with an id, ok flag and detail. The checks, in
order: config-rows, embedder-dim, store-writable, vector-record-pairing, vector-dimension.`,
  core_receipt: `core_receipt { ns?, days? }

Counted report of what memory stored and retrieved — counters only (stored, retrieved, hits,
byNamespace), never memory text.

- ns: restrict to one namespace (string).
- days: look-back window in days (integer > 0).`,
  scope: `scope

This server has no session and no agent identity, so it exposes only safe, read-only tools under a
fixed admin identity. Agent operations (store, recall over an agent's own space, forget, feedback,
episode, timeline, dream) go through the \`core_memory\` plugin tool; maintenance (purge, import,
export, reindex) is engine-only and is not on this surface.`,
};

/** The help text for a topic: the usage when none, the usage + a note when unknown. */
function helpText(topic: unknown): string {
  const t = String(topic ?? "").trim();
  if (t === "") return HELP;
  return HELP_TOPICS[t] ?? `${HELP}\n\n(no topic called "${t}")`;
}

const TOOLS = [
  {
    name: "core_recall",
    description:
      "Search memories in the global namespace only (not an agent view; per-agent recall is core_memory). Run core_help for details.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to rank by; omit for most recent." },
        limit: { type: "integer", description: "Max results (> 0)." },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "core_status",
    description:
      "Per-namespace counts and store metadata, never memory text. Run core_help for details.",
    inputSchema: {
      type: "object",
      properties: {
        ns: { type: "string", description: "One namespace only." },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "core_doctor",
    description: "Run the store's health checks. Run core_help for details.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "core_receipt",
    description:
      "Counted report of what memory stored and retrieved — counters only. Run core_help for details.",
    inputSchema: {
      type: "object",
      properties: {
        ns: { type: "string", description: "One namespace only." },
        days: { type: "integer", description: "Look-back window in days (> 0)." },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "core_help",
    description: "How to use the core-brain MCP tools. Run it alone or with a topic.",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "core_recall · core_status · core_doctor · core_receipt · scope",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
];

// ---------------------------------------------------------------------------
// TOOL DISPATCH
// ---------------------------------------------------------------------------

/**
 * Validate args, build the engine request, invoke the engine, and wrap the
 * result (or an engine error) in an MCP content envelope.
 *
 * Type-validation failures throw fail(-32602, ...) which propagate up to the
 * JSON-RPC layer.  Engine invoke() errors are caught here and returned as
 * an isError response so the caller still gets a structured answer.
 */
async function callTool(
  name: string,
  args: Args = {},
): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> {
  const t0 = Date.now();

  // -- validate and build the request (throws on bad input) -----------------
  let request: Record<string, unknown>;
  switch (name) {
    case "core_recall": {
      if (args.from !== undefined) {
        throw fail(
          -32602,
          "core_recall does not accept a 'from' argument: it reads the global namespace only " +
            "(per-agent recall is the core_memory plugin tool). — core_help core_recall"
        );
      }
      if (args.query !== undefined && typeof args.query !== "string") {
        throw fail(-32602, "core_recall: 'query' must be a string — core_help core_recall");
      }
      if (
        args.limit !== undefined &&
        (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit <= 0)
      ) {
        throw fail(-32602, "core_recall: 'limit' must be an integer > 0 — core_help core_recall");
      }
      request = { op: "recall", from: "global" };
      if (args.query !== undefined) request.query = args.query;
      if (args.limit !== undefined) request.limit = args.limit;
      break;
    }

    case "core_status": {
      if (args.ns !== undefined && typeof args.ns !== "string") {
        throw fail(-32602, "core_status: 'ns' must be a string — core_help core_status");
      }
      request = { op: "status" };
      if (args.ns !== undefined) request.ns = args.ns;
      break;
    }

    case "core_doctor": {
      request = { op: "doctor" };
      break;
    }

    case "core_receipt": {
      if (args.ns !== undefined && typeof args.ns !== "string") {
        throw fail(-32602, "core_receipt: 'ns' must be a string — core_help core_receipt");
      }
      if (
        args.days !== undefined &&
        (typeof args.days !== "number" || !Number.isInteger(args.days) || args.days <= 0)
      ) {
        throw fail(-32602, "core_receipt: 'days' must be an integer > 0 — core_help core_receipt");
      }
      request = { op: "receipt" };
      if (args.ns !== undefined) request.ns = args.ns;
      if (args.days !== undefined) request.days = args.days;
      break;
    }

    case "core_help": {
      // Help never performs an action and never touches the engine.
      if (args.topic !== undefined && typeof args.topic !== "string") {
        throw fail(-32602, "core_help: 'topic' must be a string — run core_help with no arguments");
      }
      return { content: [{ type: "text", text: helpText(args.topic) }] };
    }

    default:
      throw fail(-32602, `Unknown tool: ${name} — run core_help for the tool list`);
  }

  // -- invoke the engine ----------------------------------------------------
  let result;
  try {
    // Built field by field from validated arguments above.
    result = await engine.invoke(ADMIN, request as CoreMemoryRequest);
  } catch (err) {
    const ms = Date.now() - t0;
    if (DEBUG) console.error(`[core-brain mcp] ${name} error ${ms}ms`);
    return {
      content: [{ type: "text", text: `ERROR: ${(err as Error)?.message ?? err} — core_help ${name}` }],
      isError: true,
    };
  }

  const ms = Date.now() - t0;
  if (DEBUG) console.error(`[core-brain mcp] ${name} ok ${ms}ms`);
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

// ---------------------------------------------------------------------------
// JSON-RPC HANDLER
// ---------------------------------------------------------------------------

async function handle(method: string, params: Record<string, any> = {}): Promise<object> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params?.protocolVersion,
        serverInfo: { name: "core-brain", version: "0.1.0" },
        capabilities: { tools: {} },
      };

    case "tools/list":
      return { tools: TOOLS };

    case "tools/call":
      return callTool(params?.name, params?.arguments);

    case "ping":
      return {};

    default:
      throw fail(-32601, `Method not found: ${method}`);
  }
}

// ---------------------------------------------------------------------------

serveStdio(handle);
