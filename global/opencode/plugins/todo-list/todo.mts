#!/usr/bin/env node
// todo.mts — the todo list from outside OpenCode: the SAME ops, rules and answers as the `todo` tool.
//
// Why it exists (USER, 2026-12-16): an OpenCode session and a Claude Code session working on the same
// project must share ONE list. The Jarvis offers the list to the other client through its MCP and
// runs this command, so the rules live only in `ops.ts` and both clients get the same refusals.
//
//   node todo.mts <session id> '<json input>'   one op, e.g. '{"op":"read"}' — prints the answer
//   node todo.mts help [topic]                   the same text as `todo_help`
//
// Exit 0 with the answer on stdout (a refusal is an answer: it starts with "ERROR:"); exit 2 when the
// command itself is malformed. The op holds the list's lock, like the plugin.

import { runTodo, todoHelpText } from "./ops.ts";

const USAGE = "usage: node todo.mts <session id> '<json input>' | node todo.mts help [topic]";

function main(argv: string[]): number {
  const [first, second] = argv;
  if (first === undefined || first === "--help" || first === "-h") {
    console.log(USAGE);
    return first === undefined ? 2 : 0;
  }
  if (first === "help") {
    console.log(todoHelpText(second));
    return 0;
  }
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(first)) {
    console.error(`not a session id: ${JSON.stringify(first)}\n${USAGE}`);
    return 2;
  }
  let input: unknown;
  try {
    input = JSON.parse(second ?? "");
  } catch (error) {
    console.error(`the input is not JSON (${(error as Error).message})\n${USAGE}`);
    return 2;
  }
  console.log(runTodo(first, input));
  return 0;
}

process.exitCode = main(process.argv.slice(2));
