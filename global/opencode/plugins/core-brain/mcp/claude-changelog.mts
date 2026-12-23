// claude-changelog.mts — the `changelog` plugin for Claude Code, served by the always-on service.
//
// Same shape as claude-memory.mts: Claude Code keeps no plugin of ours, its hooks (type "http") post here,
// and behind them runs the OpenCode plugin itself (`../../changelog/index.ts`), unchanged, given a small
// context. The same feeds, the same "seen" record and the same rules decide what a session is told.
//
// Hooks (each fails open — no answer means Claude Code goes on):
//   UserPromptSubmit → the entries this session has not seen, as additionalContext
//   PostToolUse      → the call used a renamed name: the new one, once per session and name
// Tools: `changelog` and `changelog_help`, listed by the service's MCP endpoint.

type Hook = (event: Record<string, unknown>) => Promise<void>;
interface Tool { name: string; description: string; input: Record<string, unknown>; execute(input: unknown): Promise<{ content: string }> }

/** What the plugin delivered during one hook call, per session. */
const delivered = new Map<string, string[]>();
let loaded: Promise<{ hooks: Map<string, Hook>; tools: Tool[] }> | null = null;

function plugin() {
  loaded ??= (async () => {
    const hooks = new Map<string, Hook>();
    const tools: Tool[] = [];
    const { default: changelogPlugin } = await import("../../changelog/index.ts");
    await changelogPlugin.setup({
      tool: {
        transform: async (edit: (editor: { add(tool: Tool): void }) => void) => (edit({ add: (t) => tools.push(t) }), { dispose() {} }),
        hook: async (name: string, handler: Hook) => (hooks.set(`tool.${name}`, handler), { dispose() {} }),
      },
      session: {
        hook: async (name: string, handler: Hook) => (hooks.set(name, handler), { dispose() {} }),
        synthetic: async ({ sessionID, text }: { sessionID: string; text: string }) => {
          delivered.set(sessionID, [...(delivered.get(sessionID) ?? []), text]);
        },
      },
    } as any);
    return { hooks, tools };
  })();
  return loaded;
}

/** Runs one plugin hook and returns what it delivered to the session. */
async function collect(sessionID: string, run: () => Promise<void> | undefined): Promise<string> {
  delivered.delete(sessionID);
  await run();
  const text = (delivered.get(sessionID) ?? []).join("\n\n");
  delivered.delete(sessionID);
  return text;
}

const context = (event: string, text: string) => text ? { hookSpecificOutput: { hookEventName: event, additionalContext: text } } : {};

/** Answers one Claude Code hook. Never throws: an error is logged and the answer is empty. */
export async function onClaudeChangelogHook(input: Record<string, any>): Promise<object> {
  try {
    const event = String(input.hook_event_name ?? "");
    const sessionID = String(input.session_id ?? "");
    if (!sessionID) return {};
    const { hooks } = await plugin();
    switch (event) {
      case "UserPromptSubmit":
        return context(event, await collect(sessionID, () => hooks.get("prompt")?.({ sessionID })));
      case "PostToolUse":
        return context(event, await collect(sessionID, () =>
          hooks.get("tool.execute.before")?.({ sessionID, tool: String(input.tool_name ?? ""), input: input.tool_input ?? {} })));
      default:
        return {};
    }
  } catch (error) {
    console.error(`[core-brain mcp] claude changelog hook: ${(error as Error)?.message ?? error}`);
    return {};
  }
}

/** `changelog` and `changelog_help` as MCP tools of the service. */
export async function changelogTools(): Promise<Array<{ name: string; description: string; inputSchema: object }>> {
  const { tools } = await plugin();
  return tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.input }));
}

/**
 * Runs one of the changelog tools, or null when the name is not one of them. Without the changelog plugin
 * every name is "not one of them", so the other tools of the service still answer.
 */
export async function callChangelogTool(name: string, args: Record<string, unknown>): Promise<string | null> {
  const tools = await plugin().then((loadedPlugin) => loadedPlugin.tools, (error) => {
    console.error(`[core-brain mcp] changelog not loaded: ${(error as Error)?.message ?? error}`);
    return [] as Tool[];
  });
  const tool = tools.find((candidate) => candidate.name === name);
  return tool ? (await tool.execute(args)).content : null;
}
