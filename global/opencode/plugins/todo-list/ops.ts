// ops.ts — the todo list's rules: the five ops, their validation and refusals, and the help.
//
// No host here: an op gets a session id and the caller's input, reads and writes the store, and
// returns the text the caller shows. The OpenCode plugin (`index.ts`) and the command line
// (`todo.mts`, used by the Jarvis to share a list with another client) both call `runTodo`, so a
// rule changes in one place and every client sees the same answer. The ordering law itself lives
// in `lib/todo-laws.mts`.

import { clearList, filePathFor, loadList, withListLock, writeList } from "./store.ts";
import {
  clampDepthAt,
  deriveNumbers,
  displayContent,
  stripEnumeration,
} from "./format.ts";
import {
  findOrderingViolations,
  formatOrderingRejection,
  isClosedStatus,
} from "./order.ts";
import type {
  LoadResult,
  OrderingViolation,
  TodoItem,
  TodoList,
  TodoOp,
  TodoOpItem,
  TodoPriority,
  TodoStatus,
  TodoToolInput,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Shared vocabulary (spec §6).
// ---------------------------------------------------------------------------


export const OPS: readonly TodoOp[] = [
  "read",
  "write",
  "update",
  "remove",
  "clear",
];
export const STATUSES: readonly TodoStatus[] = [
  "pending",
  "in_progress",
  "completed",
  "cancelled",
];
export const PRIORITIES: readonly TodoPriority[] = ["high", "medium", "low"];

/** A stored/keyed text still carrying a legacy "1.1)" enumeration (§9 F3/F4). */
const LEGACY_PREFIX = /^\s*(\d+(?:\.\d+)*)\)/;

const GLYPH: Record<TodoStatus, string> = {
  pending: "[ ]",
  in_progress: "[~]",
  completed: "[x]",
  cancelled: "[!]",
};

// ---------------------------------------------------------------------------
// Help (house rule, USER 2026-12-13): the `todo` listing carries a SHORT description; the
// detail lives behind `todo_help { topic? }`, and every refusal ends by naming the topic.
// ---------------------------------------------------------------------------

/** The suffix every refusal ends with: the help topic that documents the rule. */
function helpPointer(topic?: string): string {
  return topic ? ` — todo_help ${topic}` : " — todo_help";
}

export const TODO_DESCRIPTION =
  "This session's todo list, shown live to the user. There is no `add` op: `write` REPLACES the " +
  "WHOLE list — `read` first, then send every item back. Run todo_help for details.";

const TODO_HELP = `todo — this session's todo list (the sidebar panel shows it live to the user).

Ops (tool \`todo\`, field \`op\`)
  read    return the current list, with ids, numbers, depth and any issues
  write   replace the WHOLE list with \`items\` (an empty array clears it)
  update  change content/status/priority/depth of items addressed by \`id\`
  remove  delete items by \`id\`
  clear   delete the whole list

THERE IS NO \`add\` OP: to add an item, \`read\`, insert it where it belongs, \`write\` the WHOLE list.
Item texts are read by the user: plain, user-friendly language, no internal jargon.

Topics: read · write · update · remove · clear · ordering · structure · statuses
  todo_help { topic: "ordering" }   the walk-in-order rules every ordering refusal points at`;

const TODO_HELP_TOPICS: Record<string, string> = {
  read: `read {}

Return the current list: every item with its id, status glyph, generated number, text and priority,
and any \`issues:\` line. It is the way to VERIFY what you wrote. Absent, empty, corrupt and
unreadable stores are four different answers. A stored list that breaks the ordering law is
announced as an \`issues:\` line (see todo_help ordering).`,
  write: `write { items: [{ content, status?, priority?, depth? }] }

Replace the whole list with \`items\` (an empty array clears it).

THERE IS NO \`add\` OP — and no way to add an item except \`write\`: call \`read\`, insert the new item
where it belongs in the list you got back, and send the WHOLE list in \`items\`. A partial list
deletes whatever you leave out, so never send only the new item.

\`write\` assigns fresh ids to every item (an id already in the store is never reused): call \`read\`
afterwards to see the ids you now have, and use those for \`update\`/\`remove\`.

Write item texts in plain, user-friendly language — the user reads the panel (no internal jargon).
An item with no content is skipped; if every item is rejected nothing is written. The candidate list
must satisfy the ordering rules (todo_help ordering); a rejection changes nothing.`,
  update: `update { items: [{ id, content?, status?, priority?, depth? }] }

Change content/status/priority/depth of items addressed by \`id\`. Ids are stable integers, never
reused — always reuse the ids reported by previous calls (\`read\` shows them). An unknown id or an
invalid value is reported as an issue. All requested changes are validated together against the
ordering rules (todo_help ordering): one refusal refuses the whole call, and the answer lists the
other changes that were not applied.`,
  remove: `remove { items: [{ id }] }

Delete items by \`id\`. Later items renumber and may be re-parented, so a removal that would leave the
list in a state the ordering rules forbid is refused too (todo_help ordering); a removal that FIXES a
violation is accepted. Removing every item deletes the list.`,
  clear: `clear {}

Delete the whole list (the file is removed). It is the only op allowed to discard a store that is
corrupt or unreadable — its data cannot be recovered; the alternative is to repair the file by hand
(or fix its permissions). When a task is accepted, ASK the user before clearing: never clear
without asking.`,
  ordering: `ordering — the list is one path, walked in order

To START, CLOSE or CANCEL an item, every item before it must already be closed (completed/cancelled)
or be one of its own ancestors in progress: \`3\`, \`3.1\`, \`3.1.2\` together are fine; \`4.3\` while
\`3.1\` is in progress, \`1.1\` while \`1\` has not started, closing \`1.4\` while \`1.3\` is pending, or
closing \`2\` while \`1\` still runs are all refused.

A closed item may not have an open descendant: finish or cancel \`1.1\` before closing or cancelling
\`1\`.

A pending item may not have a completed or cancelled descendant: start \`1\` (or close it) before
finishing \`1.1\`, and an item with a closed descendant cannot be set back to pending.

A removal or insertion that would leave any of these states behind is refused too. Rejections change
nothing: the refusal names the item (number and id) and the item that blocks it.`,
  structure: `structure — depth and numbering

Sub-steps are nested under their parent, never new roots — set \`depth\` (0 = top level, 1 = child, …)
and write the child right after its parent. Before adding a new item, look in the list for a fitting
parent.

Do NOT write numbers like \`1)\` in content — the hierarchical numbering (1, 1.1, 1.1.1…) is generated
automatically and renumbers itself on insert/remove (a legacy prefix is stripped and reported).
A level never jumps more than one step below the previous item: a level jump is clamped and
reported.`,
  statuses: `statuses — and priorities

Statuses: pending | in_progress | completed | cancelled (glyphs [ ] [~] [x] [!]; completed and
cancelled are "closed"). Priorities: high | medium | low (medium is the default and is not shown).
An unknown status or priority is reported as an issue (write falls back to pending / medium).
Which status changes are allowed depends on the order of the list: todo_help ordering.`,
};

/** Help text: usage with no topic, a topic's detail, or usage + a note for an unknown topic. */
export function todoHelpText(topic: unknown): string {
  const t = typeof topic === "string" ? topic.trim() : "";
  if (t === "") return TODO_HELP;
  return TODO_HELP_TOPICS[t] ?? `${TODO_HELP}\n\n(no topic called "${t}")`;
}

// ---------------------------------------------------------------------------
// Formatting and validation helpers.
// ---------------------------------------------------------------------------

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function withIssues(base: string, issues: string[]): string {
  if (issues.length === 0) return base;
  return `${base}\nissues: ${issues.join("; ")}`;
}

/**
 * v0.3 ordering rule (spec-ordering.md §2/§3): the CANDIDATE list is validated
 * whole — `write`/`remove` renumber and re-parent later items, so a per-item
 * check would miss the state that is about to be stored. `starts` carries the
 * ids this op actually STARTS (§4.1), so a rejection blames the item the caller
 * asked to start instead of the one already running. `closes` carries the ids
 * this op actually CLOSES — a declaration, not a selector (D11): rule B's
 * offender is always the closed member, so the set never changes a line.
 * `reverts` carries the ids this op actually sets back to `pending` — the same
 * kind of declaration for rule C (D14): its offender is always the pending item.
 * Returns the exact §4 rejection text, or null when the candidate is legal. A
 * rejection writes nothing: the stored list (and its `nextId`) stays
 * byte-identical.
 */
function orderRejection(
  items: TodoItem[],
  starts: ReadonlySet<number>,
  closes: ReadonlySet<number>,
  reverts: ReadonlySet<number>,
): string | null {
  const violations = findOrderingViolations(items, starts, closes, reverts);
  return violations.length === 0
    ? null
    : formatOrderingRejection(violations) + helpPointer("ordering");
}

// ---------------------------------------------------------------------------
// No silent failure (spec-ordering §9).
//
// A store that cannot be read must never look like "no list yet": the old
// `readList` collapsed absent/empty/corrupt/unreadable into `null`, so a broken
// file was reported as an empty session and the next `write` overwrote it.
// ---------------------------------------------------------------------------

/** A store state that CANNOT be trusted (and that no mutating op may touch). */
type BadLoad = Extract<
  LoadResult,
  { status: "corrupt" } | { status: "unreadable" }
>;

/** True when the loaded state refuses to be read (narrows the union). */
function isBadLoad(loaded: LoadResult): loaded is BadLoad {
  return loaded.status === "corrupt" || loaded.status === "unreadable";
}

/** The exact §9.2 refusal for a store we cannot trust. */
function storeRefusal(loaded: BadLoad, mode: "read" | "mutate"): string {
  const verb = mode === "read" ? "Nothing was read." : "Nothing was changed.";
  if (loaded.status === "corrupt") {
    return (
      `ERROR: the stored list for this session is corrupt (${loaded.path}): ` +
      `${loaded.detail}. ${verb} Run op "clear" to discard it (its data ` +
      `cannot be recovered), or repair the file by hand.${helpPointer("clear")}`
    );
  }
  return (
    `ERROR: the stored list for this session could not be read ` +
    `(${loaded.path}): ${loaded.detail}. ${verb} Fix the permissions, or ` +
    `run op "clear" to discard it.${helpPointer("clear")}`
  );
}

/** What `clear` actually did — every outcome says the truth (§9.2). */
function clearOutcome(sessionID: string): string {
  const loaded = loadList(sessionID);
  if (loaded.status === "absent") {
    return "TODO: no list for this session — nothing to clear.";
  }
  const removed = clearList(sessionID);
  if (!removed) return "TODO: no list for this session — nothing to clear.";
  if (loaded.status === "corrupt") {
    return "TODO: removed the corrupt list file for this session (it could not be parsed).";
  }
  if (loaded.status === "empty") {
    return "TODO: the list for this session was already empty (file removed).";
  }
  return "TODO list cleared (file removed).";
}

function formatList(list: TodoList): string {
  const count = (status: TodoStatus) =>
    list.items.filter((item) => item.status === status).length;
  const bits: string[] = [];
  for (const status of STATUSES) {
    const n = count(status);
    if (n > 0) bits.push(`${n} ${status}`);
  }
  const total = list.items.length;
  const lines = [
    `TODO: ${total} item${total === 1 ? "" : "s"} (${bits.join(", ")})`,
  ];
  const numbers = deriveNumbers(list.items);
  list.items.forEach((item, index) => {
    const priority = item.priority !== "medium" ? ` [${item.priority}]` : "";
    lines.push(
      `${item.id}: ${GLYPH[item.status]} ${numbers[index]}) ${displayContent(item)}${priority}`,
    );
  });
  return lines.join("\n");
}

/**
 * Builds a fresh item array from raw input, assigning stable ids that are
 * never reused within the file's lifetime. `base` continues the id sequence
 * (used by write); pass null to start at id 1.
 */
function buildItems(
  rawItems: TodoOpItem[],
  base: TodoList | null,
): {
  items: TodoItem[];
  afters: Array<number | undefined>;
  nextId: number;
  issues: string[];
} {
  const used = new Set<number>();
  /** Ids already assigned to an item OF THIS REQUEST (§9.1 F5). */
  const fromRequest = new Set<number>();
  let nextId = 1;
  if (base) {
    for (const item of base.items) used.add(item.id);
    for (const id of used) if (id >= nextId) nextId = id + 1;
    if (typeof base.nextId === "number" && base.nextId > nextId) {
      nextId = base.nextId;
    }
  }
  const items: TodoItem[] = [];
  const afters: Array<number | undefined> = [];
  const issues: string[] = [];
  for (const raw of rawItems) {
    let content = typeof raw?.content === "string" ? raw.content.trim() : "";
    if (!content) {
      issues.push("skipped an item with no content");
      continue;
    }
    let id: number;
    if (isPositiveInt(raw.id) && !used.has(raw.id)) {
      id = raw.id;
    } else {
      while (used.has(nextId)) nextId++;
      id = nextId++;
      // §9.1 F5: an id substitution is never silent.
      if (raw.id !== undefined) {
        if (!isPositiveInt(raw.id)) {
          issues.push(
            `id ${JSON.stringify(raw.id)} is not a positive integer — assigned id ${id} instead`,
          );
        } else if (fromRequest.has(raw.id)) {
          issues.push(
            `id ${raw.id} was already used by an item in this request — assigned id ${id} instead`,
          );
        }
      }
    }
    used.add(id);
    fromRequest.add(id);
    for (const taken of used) if (taken >= nextId) nextId = taken + 1;

    let status: TodoStatus = "pending";
    if (raw.status !== undefined) {
      if (STATUSES.includes(raw.status)) {
        status = raw.status;
      } else {
        issues.push(
          `id ${id}: unknown status ${JSON.stringify(raw.status)} — used "pending"`,
        );
      }
    }
    let priority: TodoPriority = "medium";
    if (raw.priority !== undefined) {
      if (PRIORITIES.includes(raw.priority)) {
        priority = raw.priority;
      } else {
        issues.push(
          `id ${id}: unknown priority ${JSON.stringify(raw.priority)} — used "medium"`,
        );
      }
    }
    // 0.2: depth is explicit when valid; otherwise inferred from a legacy
    // "1.1)" prefix in the text; otherwise 0. The text prefix is stripped.
    // §9.1 F3: stripping is reported, never silent.
    const prefixMatch = LEGACY_PREFIX.exec(content);
    const prefixText = prefixMatch ? `${prefixMatch[1]})` : null;
    const stripped = stripEnumeration(content);
    const rawDepth = raw.depth;
    let depth: number;
    if (rawDepth !== undefined) {
      if (
        typeof rawDepth === "number" &&
        Number.isInteger(rawDepth) &&
        rawDepth >= 0
      ) {
        depth = rawDepth;
      } else {
        issues.push(
          `id ${id}: invalid depth ${JSON.stringify(rawDepth)} — used ${stripped.depth ?? 0}`,
        );
        depth = stripped.depth ?? 0;
      }
    } else {
      depth = stripped.depth ?? 0;
    }
    if (prefixText && stripped.text && stripped.text !== content) {
      issues.push(
        `id ${id}: removed the "${prefixText}" prefix from the text — numbering is generated`,
      );
    }
    content = stripped.text || content;
    items.push({ id, content, status, priority, depth });
    // §9.1 F6: a non-integer `after` falls back to "append at the end" — and
    // says so instead of silently relocating the item.
    if (raw.after !== undefined && !isPositiveInt(raw.after)) {
      issues.push(
        `id ${id}: "after" must be a positive integer (got ${JSON.stringify(raw.after)}) — appended at the end`,
      );
    }
    afters.push(isPositiveInt(raw.after) ? raw.after : undefined);
  }
  return { items, afters, nextId, issues };
}

// ---------------------------------------------------------------------------
// Operations (spec §6).
// ---------------------------------------------------------------------------

function opRead(sessionID: string): string {
  // §9.1 F1/F2: report the REAL state — absent, empty, corrupt and unreadable
  // are four different answers, never collapsed into "no list".
  const loaded = loadList(sessionID);
  if (isBadLoad(loaded)) return storeRefusal(loaded, "read");
  if (loaded.status === "absent") return "TODO: no list for this session yet.";
  if (loaded.status === "empty") {
    return "TODO: the list for this session is empty (the file exists and holds no items).";
  }
  const list = loaded.list;
  const notes: string[] = [];
  // §9.1 F10 / §8 D8: a stored list that violates the ordering law is
  // announced — the FIRST offending pair (lowest offender index; for one
  // offender the in-progress clause first, then pending, then the new
  // open-descendant clause) in the §4 reason sentences, then the law restated.
  const violations = findOrderingViolations(list.items);
  if (violations.length > 0) {
    const first = violations[0];
    if (first.reason === "open_descendant") {
      notes.push(
        `list is in an invalid state — ${first.number} is closed while ` +
          `${first.blockerNumbers[0]} is still open; mutating ops will refuse ` +
          `until every descendant of a closed item is closed too.`,
      );
    } else if (first.reason === "closed_descendant") {
      notes.push(
        `list is in an invalid state — ${first.number} is pending while ` +
          `${first.blockerNumbers[0]} is already closed; mutating ops will ` +
          `refuse until every descendant of a pending item is pending too.`,
      );
    } else {
      // Rule D (v0.3.6) owns both directions of the same pair: the earlier
      // blocker's state decides the sentence, the offender's own status only
      // decides whether the gesture was a start or a close.
      const blockerState =
        first.reason === "in_progress"
          ? "is still in progress"
          : "is not in progress";
      const offenderState = isClosedStatus(first.offenderStatus)
        ? "is closed"
        : "is in progress";
      notes.push(
        `list is in an invalid state — ${first.number} ${offenderState} while ` +
          `${first.blockerNumbers[0]} ${blockerState}; mutating ops will refuse ` +
          `until every item before a started item is closed or is one of its ` +
          `in-progress ancestors.`,
      );
    }
  }
  // §9.1 F4: stored text that still carries a legacy prefix is not what the
  // dump shows — say it once instead of pretending the two agree.
  const legacy = list.items.filter((item) => LEGACY_PREFIX.test(item.content))
    .length;
  if (legacy > 0) {
    notes.push(
      `${legacy} items store a legacy numbered prefix; the display omits it — ` +
        `rewrite those texts without the prefix to clear this note.`,
    );
  }
  return notes.reduce(
    (text, note) => `${text}\nissues: ${note}`,
    formatList(list),
  );
}

function opWrite(sessionID: string, rawItems: TodoOpItem[] | undefined): string {
  // §9.1 F1: a store we cannot trust is refused BEFORE any computation.
  const loaded = loadList(sessionID);
  if (isBadLoad(loaded)) return storeRefusal(loaded, "mutate");
  const raw = rawItems ?? [];
  // §9.1 F7/F8: only an EXPLICIT empty request clears. A request whose every
  // item was rejected must never destroy the existing list — and with no file
  // behind it, `write []` must not claim it cleared one.
  if (raw.length === 0) {
    if (loaded.status === "absent") {
      return "TODO: no list for this session — nothing to clear.";
    }
    // §9.2: the empty-store sentence says "(file removed)" — so the file must
    // actually go, exactly as the `clear` op does. Returning first left the
    // empty file on disk and the next `read` contradicted the answer.
    clearList(sessionID);
    if (loaded.status === "empty") {
      return "TODO: the list for this session was already empty (file removed).";
    }
    return "TODO list cleared.";
  }
  const base = loaded.status === "ok" ? loaded.list : null;
  const { items, nextId, issues } = buildItems(raw, base);
  if (items.length === 0) {
    return (
      withIssues(
        "ERROR: nothing valid to write: every item in the request was rejected.",
        issues,
      ) + `\nNothing was changed.${helpPointer("write")}`
    );
  }
  items.forEach((_, index) => clampDepthAt(items, index, issues));
  // §4.1: `write` replaces the list — no item has a prior state, so EVERY
  // in-progress item of the candidate is a start, and there is nothing to
  // close (the close set is deliberately empty for `write`).
  const rejection = orderRejection(
    items,
    new Set(
      items.filter((item) => item.status === "in_progress").map((item) => item.id),
    ),
    new Set(),
    new Set(),
  );
  if (rejection !== null) return rejection;
  const list: TodoList = { sessionID, nextId, items };
  writeList(sessionID, list);
  return withIssues(`TODO list replaced.\n${formatList(list)}`, issues);
}

function opUpdate(
  sessionID: string,
  rawItems: TodoOpItem[] | undefined,
): string {
  const loaded = loadList(sessionID);
  if (isBadLoad(loaded)) return storeRefusal(loaded, "mutate");
  if (loaded.status === "absent") {
    return "TODO: no list for this session yet — nothing to update.";
  }
  if (loaded.status === "empty") {
    return "TODO: the list for this session is empty — nothing to update.";
  }
  const base = loaded.list;
  // §4.1: snapshot the statuses BEFORE any mutation — a start is a TRANSITION
  // to in_progress; re-sending in_progress for a running item is NOT a start.
  const before = new Map(
    base.items.map((item) => [item.id, item.status] as const),
  );
  const issues: string[] = [];
  /** Changes this call would apply, itemised for the §9.1 F9 refusal line. */
  const applied: Array<{ id: number; field: string }> = [];
  let changes = 0;
  for (const raw of rawItems ?? []) {
    if (!isPositiveInt(raw?.id)) {
      issues.push("update skipped: missing integer id");
      continue;
    }
    const item = base.items.find((candidate) => candidate.id === raw.id);
    if (!item) {
      issues.push(`id ${raw.id}: not in the list`);
      continue;
    }
    if (raw.content !== undefined) {
      const trimmed = typeof raw.content === "string" ? raw.content.trim() : "";
      // §9.1 F3: a stripped legacy prefix is reported on update too.
      const prefixMatch = LEGACY_PREFIX.exec(trimmed);
      const prefixText = prefixMatch ? `${prefixMatch[1]})` : null;
      const stripped = stripEnumeration(trimmed);
      const content = stripped.text || trimmed;
      if (content) {
        if (prefixText && stripped.text && stripped.text !== trimmed) {
          issues.push(
            `id ${raw.id}: removed the "${prefixText}" prefix from the text — numbering is generated`,
          );
        }
        if (item.content !== content) {
          applied.push({ id: raw.id, field: "content" });
        }
        item.content = content;
        changes++;
      } else {
        issues.push(`id ${raw.id}: empty content ignored`);
      }
    }
    if (raw.status !== undefined) {
      if (STATUSES.includes(raw.status)) {
        if (item.status !== raw.status) {
          applied.push({ id: raw.id, field: "status" });
        }
        item.status = raw.status;
        changes++;
      } else {
        issues.push(`id ${raw.id}: unknown status ${JSON.stringify(raw.status)}`);
      }
    }
    if (raw.priority !== undefined) {
      if (PRIORITIES.includes(raw.priority)) {
        if (item.priority !== raw.priority) {
          applied.push({ id: raw.id, field: "priority" });
        }
        item.priority = raw.priority;
        changes++;
      } else {
        issues.push(
          `id ${raw.id}: unknown priority ${JSON.stringify(raw.priority)}`,
        );
      }
    }
    if (raw.depth !== undefined) {
      const rd = raw.depth;
      if (typeof rd === "number" && Number.isInteger(rd) && rd >= 0) {
        if (item.depth !== rd) {
          applied.push({ id: raw.id, field: "depth" });
        }
        item.depth = rd;
        changes++;
      } else {
        issues.push(`id ${raw.id}: invalid depth ${JSON.stringify(rd)}`);
      }
    }
    clampDepthAt(base.items, base.items.indexOf(item), issues);
  }
  // §4.1: ids whose requested status transitions to in_progress in this call
  // are starts — one `before` snapshot serves both sets.
  const starts = new Set<number>();
  for (const raw of rawItems ?? []) {
    if (
      raw?.status === "in_progress" &&
      isPositiveInt(raw.id) &&
      before.get(raw.id) !== "in_progress"
    ) {
      starts.add(raw.id);
    }
  }
  // §4.1: the sibling set — ids whose status transitions to a CLOSED state in
  // this call (the same `before` snapshot serves both sets). Re-sending
  // `completed` for an already completed item is not a close, and neither is
  // switching `completed` → `cancelled`.
  const closes = new Set<number>();
  for (const raw of rawItems ?? []) {
    if (!raw || !isPositiveInt(raw.id)) continue; // unknown ids are refused
    const prior = before.get(raw.id); // undefined ⇒ the id is not in the list
    if (
      prior !== undefined &&
      raw.status !== undefined &&
      STATUSES.includes(raw.status) &&
      isClosedStatus(raw.status) &&
      !isClosedStatus(prior)
    ) {
      closes.add(raw.id);
    }
  }
  // §4.1: ids whose requested status transitions back to `pending` are reverts
  // (rule C) — read from the same `before` snapshot. Re-sending `pending` for
  // an item already pending is not a revert.
  const reverts = new Set<number>();
  for (const raw of rawItems ?? []) {
    if (!raw || !isPositiveInt(raw.id)) continue;
    const prior = before.get(raw.id);
    if (
      prior !== undefined &&
      prior !== "pending" &&
      raw.status === "pending"
    ) {
      reverts.add(raw.id);
    }
  }
  // v0.3: one candidate list (all requested changes applied + clamped, never
  // per item) is validated before anything is persisted. §9.1 F9: a refusal
  // itemises the non-offending changes that were discarded with it.
  const violations = findOrderingViolations(
    base.items,
    starts,
    closes,
    reverts,
  );
  if (violations.length > 0) {
    // §9.1 F9: only NON-offending changes are "discarded". Besides the
    // offenders, a blocker is involved when THIS call changed its `status` or
    // `depth` — that is the change that made it a blocker (T48: `1.1` closed
    // under a pending `1`; T50: the depth move itself). A content/priority edit
    // on a blocker stays an unrelated discarded change.
    const causal = new Set(
      applied
        .filter((change) => change.field === "status" || change.field === "depth")
        .map((change) => change.id),
    );
    const involved = new Set<number>();
    for (const violation of violations) {
      involved.add(violation.itemId);
      for (const blockerId of violation.blockerIds) {
        if (causal.has(blockerId)) involved.add(blockerId);
      }
    }
    const discarded = applied.filter((change) => !involved.has(change.id));
    const lines = formatOrderingRejection(violations).split("\n");
    const trailer = lines.pop() ?? "Nothing was changed.";
    if (discarded.length > 0) {
      const plural = discarded.length === 1 ? "" : "s";
      lines.push(
        `refused whole: ${discarded.length} other requested change${plural} ` +
          `${discarded.length === 1 ? "was" : "were"} not applied (` +
          `${discarded.map((change) => `id ${change.id} ${change.field}`).join(", ")}).`,
      );
    }
    lines.push(trailer + helpPointer("ordering"));
    return lines.join("\n");
  }
  writeList(sessionID, base);
  return withIssues(
    `TODO updated (${changes} change${changes === 1 ? "" : "s"}).\n${formatList(base)}`,
    issues,
  );
}

function opRemove(
  sessionID: string,
  rawItems: TodoOpItem[] | undefined,
): string {
  const loaded = loadList(sessionID);
  if (isBadLoad(loaded)) return storeRefusal(loaded, "mutate");
  if (loaded.status === "absent") {
    return "TODO: no list for this session yet — nothing to remove.";
  }
  if (loaded.status === "empty") {
    return "TODO: the list for this session is empty — nothing to remove.";
  }
  const base = loaded.list;
  const issues: string[] = [];
  const ids = new Set<number>();
  for (const raw of rawItems ?? []) {
    if (isPositiveInt(raw?.id)) {
      ids.add(raw.id);
    } else {
      issues.push("remove skipped: missing integer id");
    }
  }
  const keep: TodoItem[] = [];
  for (const item of base.items) {
    if (ids.has(item.id)) {
      ids.delete(item.id);
      continue;
    }
    keep.push(item);
  }
  for (const leftover of ids) issues.push(`id ${leftover}: not in the list`);
  if (keep.length === base.items.length) {
    return withIssues(
      "TODO: nothing was removed — pass the ids as items: [{ id }]. Nothing was changed.",
      issues,
    );
  }
  if (keep.length === 0) {
    clearList(sessionID);
    return withIssues("TODO list is now empty — removed.", issues);
  }
  // §4.1: fail-closed (D12) — a removal that leaves the list illegal is
  // rejected too; removals that FIX a violation are accepted. A removal never
  // starts, closes nor reverts anything, so all three sets are empty (fallback
  // attribution applies) — it can still CAUSE the close-rule violation by
  // re-parenting an open item under a closed one (§4, N9), or the pending-rule
  // violation by re-parenting a closed item under a pending one (§4, T45).
  const rejection = orderRejection(
    keep,
    new Set<number>(),
    new Set<number>(),
    new Set<number>(),
  );
  if (rejection !== null) return rejection;
  const list: TodoList = { sessionID, nextId: base.nextId, items: keep };
  writeList(sessionID, list);
  return withIssues(`TODO updated (items removed).\n${formatList(list)}`, issues);
}

function opClear(sessionID: string): string {
  // §9.1 F1: `clear` is the ONLY op allowed to destroy a store that cannot be
  // read — and it says which of the four outcomes actually happened.
  return clearOutcome(sessionID);
}

// ---------------------------------------------------------------------------
// One call, whatever the client (spec §6).
// ---------------------------------------------------------------------------

/** True when `input.op` names one of the five ops (the caller may then report progress). */
export function isKnownOp(input: unknown): boolean {
  const op = (input as Partial<TodoToolInput> | null | undefined)?.op;
  return typeof op === "string" && OPS.includes(op as TodoOp);
}

/** Runs one op on one session's list and returns the text for the caller. Never throws. */
export function runTodo(sessionID: string, input: unknown): string {
  const parsed = (input ?? {}) as Partial<TodoToolInput>;
  const op = parsed.op as string | undefined;
  // The `add` op was REMOVED on 2026-11-16 (USER): agents could not use it —
  // they missed `after`, never knew where an item landed, and only got it right
  // when they rewrote the whole list. Adding happens ONLY through `write` with
  // the whole list, and the refusal names the way out instead of leaving the
  // caller guessing what "unknown op" means.
  if (op === "add") {
    return (
      "ERROR: there is no `add` op. To add an item, send the WHOLE list with " +
      "`write`: call `read` first, insert the new item where it belongs, " +
      "and send every item back — a partial list deletes the rest. " +
      `Nothing was changed.${helpPointer("write")}`
    );
  }
  if (typeof op !== "string" || !OPS.includes(op as TodoOp)) {
    return (
      `ERROR: unknown op ${JSON.stringify(parsed.op)}; expected one of: ${OPS.join(", ")} ` +
      `(there is no \`add\`: \`write\` replaces the whole list).${helpPointer()}`
    );
  }
  try {
    // The whole op holds the list's lock: two clients may share it (store.ts, withListLock).
    return withListLock(sessionID, () => {
      switch (op as TodoOp) {
        case "read":
          return opRead(sessionID);
        case "write":
          return opWrite(sessionID, parsed.items);
        case "update":
          return opUpdate(sessionID, parsed.items);
        case "remove":
          return opRemove(sessionID, parsed.items);
        case "clear":
          return opClear(sessionID);
      }
      return `ERROR: unreachable op ${op}.`;
    });
  } catch (e) {
    console.error("[todo-list] execute failed:", e);
    // §9.1 F12: a thrown exception says whether anything was persisted and why
    // it is safe to assume it was not (writes are atomic tmp + rename).
    const message = e instanceof Error ? e.message : String(e);
    let leftover = "a leftover .tmp file can be deleted safely";
    try {
      leftover = `a leftover "${filePathFor(sessionID)}.tmp" can be deleted safely`;
    } catch {
      // the path itself is unusable — keep the generic note
    }
    return (
      `ERROR: todo ${op} failed: ${message}. Nothing was changed (writes ` +
      `are atomic: ${leftover}).`
    );
  }
}
