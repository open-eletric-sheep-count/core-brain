---
name: core-brain-service-key
description: "Explains the Core Brain service key to the USER: what the key is, why it exists, why a session opened before the key changed is refused until it restarts, and, only when the key leaked or is gone, the one way to make a new one (reset-token; installing never asks about the key). Use when a core-brain call is refused with 403 or a message naming reset-token, when the core-brain MCP server fails to connect, when memory stops answering, or when the USER asks to change, recover, or reset the Core Brain key or password."
---

# The Core Brain service key

The Core Brain service listens on the loopback port (127.0.0.1:7130 by default). Every user of the
computer can reach that port, so the service asks each caller for a **key**. The key is a random string in
one file that only the USER's own account can read:

```text
~/.config/core-brain/service-token        (or $CORE_BRAIN_HOME/service-token)
```

The USER never types it and never has to remember it. Being logged in as themselves is the proof. The
installer gives the key to every client: the Claude Code hooks, the Codex MCP entry and hook, OpenCode's
memory plugin, and Claude Code's MCP entry, which reads the file through a small helper.

## How to recognise a key problem

- A core-brain tool or hook answers **403** with a message that names `reset-token`.
- The `core-brain` MCP server **fails to connect**, while `systemctl --user status core-brain-mcp` shows the
  service running.
- `npx @oesc/core-brain doctor` prints `FAIL  service key accepted`.

If the service itself is down, the key is not the cause: follow the service error instead.

## First: restart the session, not the key

A client reads the key when its session starts. A session opened before the key was installed or changed
is refused until it restarts, while sessions opened after work (measured 2026-12-28: a Claude Code session
from 2026-12-24 was refused, one from after the change was not). This is the usual cause, and a new key
does not fix it: it only forces every other session to restart too.

If the USER still wants Core Brain in this session, ask the USER to restart it:

- **OpenCode:** restart OpenCode.
- **Claude Code:** restart this session (`claude --resume` keeps the conversation), and every other
  session opened before the change.
- **Codex:** restart the Codex session.

You cannot restart your own session: ask the USER, and go on without Core Brain until they do.

## Only when the key leaked or is gone: make a new one

Say it in the USER's language, in plain words. Do not show the key, and never put it in chat, logs, or
files. Offer a new key only if the key file was deleted or edited by hand, the USER believes someone else
read it, or a restarted session is still refused. Then offer the way to make one:

**One command:** `cd ~ && npx @oesc/core-brain reset-token`. It makes a new key and gives it to every client
at once, without asking. Installing or updating never makes a new key: they keep the key they find.

After either one:

- **Restart the open agent sessions** (Claude Code, Codex, OpenCode). A session opened before the change
  still holds the old key in its hooks; Core Brain tells each of them once, with a `[core-brain:key-change]`
  line, which restart its client needs.
- **Nothing is lost.** Memories, schedules and skills stay as they are; the key only controls who may talk
  to the service.
- To check, run `npx @oesc/core-brain doctor`: `service key accepted` should read `ok`.

## When to suggest a new key without a failure

- The key file was deleted or edited by hand.
- The USER believes someone else read it: for example, a configuration file was shared or committed.

## What the agent must not do

- Do not run `reset-token` or reinstall on your own: the USER decides, because every open session has to
  restart.
- Do not copy the key into another file, a message, or a command line.
- Do not turn the check off or point clients at another port to get around it.
