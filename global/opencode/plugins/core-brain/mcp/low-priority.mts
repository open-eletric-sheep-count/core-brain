// The service yields to the USER's own programs (USER, 2026-12-26), one step below normal and not the lowest,
// because it also answers every prompt's hooks: it trains the skill search and runs the
// memory model, and every thread it starts after this inherits the lower priority. http.mts imports this
// module first, so it runs before any other module can start a thread. A refusal is logged, never fatal.
import { constants, setPriority } from "node:os";

try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch (error) {
  console.error(`[core-brain mcp] priority left as it was: ${(error as Error)?.message ?? error}`);
}
