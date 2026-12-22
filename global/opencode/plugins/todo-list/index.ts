// todo-list — OpenCode V2 plugin, server entry (spec: todo-list-spec.md).
//
// Registers the single `todo` tool (incremental ops over one list per session)
// and a context hook that adds at most ONE reminder line to the system block
// while this session's list is non-empty (spec Q6/Q15).
//
// 0.2.2: the reminder is delivered through `ctx.session.hook("context")` and
// `event.system` — NEVER by editing `event.prompt.text`. The prompt hook's text
// edits "become the canonical persisted user input" (host docs, quoted in
// context-inject), so prepending the line there glued it to the USER's own
// message and the transcript read as if the USER had typed
// "TODO: 12 items — update it if something changed." (measured in the live
// sessions of 2026-09-23). The system block is rebuilt by the host for every
// model request, so the reminder can never accumulate in the history.
//
// Module shape (deliberate, same rationale as context-inject): the
// default export is a PLAIN OBJECT { id, setup } and NO runtime package is
// imported — the V2 loader validates only the module shape, and a runtime
// import could resolve up to a stale V1 package (a V1 `@opencode-ai/plugin`
// lives in ~/.config/opencode/node_modules) and fail every load. The ctx
// surface used is declared structurally below.
// Source: https://opencode.ai/v2/docs/build/plugins — tools transform
// (`ctx.tool.transform`) and the session "prompt" hook (`ctx.session.hook`).

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadList } from "./store.ts";
import { isChange } from "./changed.ts";
import { registerTodoRpc } from "./rpc.ts";
import {
  isKnownOp,
  OPS,
  PRIORITIES,
  runTodo,
  STATUSES,
  TODO_DESCRIPTION,
  todoHelpText,
} from "./ops.ts";
import type { TodoToolInput } from "./types.ts";

// ---------------------------------------------------------------------------
// Structural slice of the V2 plugin context (see module-shape note above).
// ---------------------------------------------------------------------------

interface Registration {
  dispose(): void | Promise<void>;
}

interface ToolProgressLike {
  progress?(input: { status?: string }): Promise<void> | void;
}

interface ToolInfoLike {
  name: string;
  description: string;
  input: Record<string, unknown>;
  execute(input: unknown, tool?: unknown): Promise<{ content: string }>;
}

interface ToolEditorLike {
  add(tool: ToolInfoLike): void;
}

interface ContextHookEvent {
  readonly sessionID: string;
  system: Array<{ type: "text"; text: string }>;
}

interface TodoPluginContext {
  tool: {
    transform(
      callback: (editor: ToolEditorLike) => void,
    ): Promise<Registration>;
  };
  session: {
    hook(
      name: "context",
      callback: (event: ContextHookEvent) => void | Promise<void>,
    ): Promise<Registration>;
  };
  /** Optional: runtimes without plugin RPC omit it, and nothing is announced. */
  rpc?: {
    register?(
      definition: unknown,
      handlers: unknown,
    ): Promise<Registration & { events?: { emit?: (name: string, data: unknown) => Promise<unknown> } }>;
  };
}

// ---------------------------------------------------------------------------
// Host vocabulary.
// ---------------------------------------------------------------------------

const LOG_TAG = "[todo-list]";

// ---------------------------------------------------------------------------
// Session resolution.
//
// EMPIRICAL (spec §12 open item #1): the docs show `execute(input, tool)` with
// `tool.progress(...)`, but the full shape of the second argument is not
// documented. Resolve the session id defensively (direct field, then common
// nested carriers, then the last session seen by the prompt hook — which fires
// before tool execution within the same round) and record the observed keys
// ONCE into the debug log so the first live test confirms the real shape.
// ---------------------------------------------------------------------------

let activeSessionID: string | null = null;
let probedToolArg = false;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function resolveSessionID(toolArg: unknown): string | null {
  const top = asRecord(toolArg);
  if (top) {
    for (const key of ["sessionID", "sessionId"]) {
      const direct = top[key];
      if (typeof direct === "string" && direct) return direct;
    }
    for (const carrier of [
      "context",
      "ctx",
      "data",
      "call",
      "toolCall",
      "info",
      "session",
    ]) {
      const nested = asRecord(top[carrier]);
      if (!nested) continue;
      for (const key of ["sessionID", "sessionId"]) {
        const value = nested[key];
        if (typeof value === "string" && value) return value;
      }
    }
  }
  return activeSessionID;
}

function probeToolArgOnce(toolArg: unknown, sessionID: string | null): void {
  if (probedToolArg) return;
  probedToolArg = true;
  try {
    const top = asRecord(toolArg);
    const keys = top ? Object.keys(top).join(",") : String(toolArg);
    const dir = path.join(os.homedir(), ".local", "share", "opencode-todo");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      path.join(dir, "debug.log"),
      `[${new Date().toISOString()}] execute second-arg keys: [${keys}]; ` +
        `resolved sessionID: ${sessionID}\n`,
    );
  } catch {
    // Diagnostics must never break the tool.
  }
}

// ---------------------------------------------------------------------------
// Tool execution.
// ---------------------------------------------------------------------------

async function execute(
  input: unknown,
  toolArg?: unknown,
): Promise<{ content: string }> {
  const sessionID = resolveSessionID(toolArg);
  probeToolArgOnce(toolArg, sessionID);
  if (!sessionID) {
    return {
      content:
        "ERROR: todo-list could not determine this session's id; nothing was " +
        "read or written. (See ~/.local/share/opencode-todo/debug.log)",
    };
  }
  const progress = (toolArg as ToolProgressLike | undefined)?.progress;
  if (isKnownOp(input) && typeof progress === "function") {
    try {
      await progress.call(toolArg, { status: `todo ${(input as TodoToolInput).op}` });
    } catch {
      // progress reporting is advisory — never fail the tool over it
    }
  }
  // The rules live in ops.ts, shared with the command line the Jarvis uses.
  return { content: runTodo(sessionID, input) };
}

// ---------------------------------------------------------------------------
// Plugin definition.
// ---------------------------------------------------------------------------

export default {
  id: "todo-list",
  async setup(ctx: TodoPluginContext) {
    // Announce "something changed" after a successful mutation, so a listener (today:
    // the Orca panel bridge) can react without this plugin knowing it exists. A runtime
    // without RPC, or with no listener, changes nothing here.
    const announce = await registerTodoRpc(ctx, (message) => console.error(`${LOG_TAG} ${message}`));
    const executeAndAnnounce = async (input: unknown, toolArg?: unknown) => {
      const outcome = await execute(input, toolArg);
      const op = (input as Partial<TodoToolInput> | undefined)?.op;
      if (announce && isChange(op, outcome?.content)) {
        const sessionID = resolveSessionID(toolArg);
        if (sessionID) announce(sessionID);
      }
      return outcome;
    };

    const toolRegistration = await ctx.tool.transform((editor) => {
      editor.add({
        name: "todo",
        // The detail that used to sit here (2.5k chars) lives in todo_help (house rule, 2026-12-13).
        description: TODO_DESCRIPTION,
        input: {
          type: "object",
          properties: {
            op: { type: "string", enum: [...OPS] },
            items: {
              type: "array",
              description: "write: the WHOLE list. update/remove: items by id.",
              items: {
                type: "object",
                properties: {
                  id: {
                    type: "integer",
                    description:
                      "Existing item id (required for update/remove).",
                  },
                  content: {
                    type: "string",
                    description: "Plain text for the user; no '1)' prefix.",
                  },
                  status: { type: "string", enum: [...STATUSES] },
                  priority: { type: "string", enum: [...PRIORITIES] },
                  depth: {
                    type: "integer",
                    description: "0 = top, 1 = child, … (one level at a time).",
                  },
                },
              },
            },
          },
          required: ["op"],
        },
        execute: executeAndAnnounce,
      });
      // Help never performs an action and never touches the store.
      editor.add({
        name: "todo_help",
        description: "How to use the todo tool. Run it alone or with a topic.",
        input: {
          type: "object",
          properties: {
            topic: {
              type: "string",
              description: "read · write · update · remove · clear · ordering · structure · statuses",
            },
          },
        },
        execute: async (input: unknown) => ({
          content: todoHelpText((input as { topic?: unknown } | undefined)?.topic),
        }),
      });
    });

    // ONE reminder line while the list is non-empty (spec Q6/Q15), delivered as
    // system context — never by editing the USER's prompt text (0.2.2, see the
    // module header). The static API how-to lives in context-inject, not here.
    const hookRegistration = await ctx.session.hook("context", async (event) => {
      const sessionID = event?.sessionID;
      if (typeof sessionID !== "string" || !sessionID) return;
      // Remember for tool calls whose second argument does not carry the id.
      activeSessionID = sessionID;
      try {
        const loaded = loadList(sessionID);
        if (loaded.status === "corrupt" || loaded.status === "unreadable") {
          // §9.1 F11: a broken store is announced, never silently skipped.
          const reason =
            loaded.status === "corrupt"
              ? "corrupt store"
              : "store could not be read";
          if (Array.isArray(event?.system)) {
            event.system.push({
              type: "text",
              text:
                `TODO: list unreadable (${reason}) — run the todo tool op ` +
                `"read" for details.`,
            });
          }
          return;
        }
        if (loaded.status !== "ok") return; // absent or empty — inject nothing
        const list = loaded.list;
        const inProgress = list.items.filter(
          (item) => item.status === "in_progress",
        ).length;
        const suffix = inProgress > 0 ? `, ${inProgress} in progress` : "";
        const total = list.items.length;
        const line =
          `TODO: ${total} item${total === 1 ? "" : "s"}${suffix} — ` +
          `update it if something changed.`;
        // The host rebuilds `system` for every model request, so pushing here
        // never accumulates in the history; a runtime that hands over no array
        // is simply skipped.
        if (Array.isArray(event?.system)) {
          event.system.push({ type: "text", text: line });
        }
      } catch (e) {
        // The hook must never break prompt admission.
        console.error(`${LOG_TAG} context hook failed:`, e);
      }
    });

    return () => {
      void Promise.resolve(toolRegistration?.dispose?.()).catch(() => {});
      void Promise.resolve(hookRegistration?.dispose?.()).catch(() => {});
    };
  },
};
