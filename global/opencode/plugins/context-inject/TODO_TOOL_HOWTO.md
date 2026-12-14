# TODO TOOL — HOW TO

This session has a live todo list: the `todo` tool maintains it and the user
watches it in the sidebar panel "Todos" (below the MCP block). Keep it current.

## Which `todo` tool — read this first (two exist)

There are TWO tools named `todo` in this environment; only ONE works:

- The **native** opencode `todo` tool is **DISABLED** in this setup. Calling
  `todo` directly (as a normal session tool) resolves to it and fails with
  `No tool named "todo" is currently available`.
- The **plugin** `todo` (from the `todo-list` plugin, the one that feeds this
  panel) is the only usable one, and it is reachable **ONLY inside `execute`**
  as `tools["todo"]({ op: "read" })` (call `search({query: "todo"})` first to
  confirm the path `tools.todo` is in the runtime catalog).
- Its manual is `tools["todo_help"]({ topic? })`, reached the same way: no
  topic for the overview, or `read` · `write` · `update` · `remove` · `clear` ·
  `ordering` · `structure` · `statuses`. Every refusal ends with
  `— todo_help <topic>`: read that topic before retrying.

## When
- Multi-step or long work: write the items BEFORE starting, then update as you
  go.
- Progress honestly: pending / in_progress / completed / cancelled; clear the
  list when the work is done.
- Task accepted (finish-task): ASK the user whether to remove the list
  (`clear`) — never clear without asking.

## The rules most often broken
- **There is no `add` op.** Adding = `write` with the WHOLE list: `read` first,
  insert the new item where it belongs, send every item back. A partial list
  deletes whatever you leave out.
- `write` assigns fresh ids, so `read` again before any `update`/`remove`.
- Sub-steps go right after their parent with `depth` + 1 — never as new roots,
  never with numbers like `1)` in the text (numbering is generated).
- The list is walked in order: an item can start or close only when every item
  before it is closed or is its own in-progress ancestor (`todo_help ordering`).
- Item texts are READ BY THE USER: plain, friendly language, short, no internal
  jargon. Do not paste the list into chat (the user sees the panel).
