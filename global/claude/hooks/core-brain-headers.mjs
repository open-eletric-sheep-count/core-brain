// Claude Code's headersHelper for the core-brain MCP server: prints the header that carries the service
// key, read from its file on every connection, so ~/.claude.json never holds the key and a new key needs
// no new registration. Prints {} when the file is missing: the service then answers how to make one.
// Usage: node core-brain-headers.mjs <service-token file>
import { readFileSync } from "node:fs";

let token = "";
try {
  token = readFileSync(process.argv[2], "utf8").trim();
} catch (error) {
  console.error(`[core-brain] no service key at ${process.argv[2]}: ${error.message ?? error}`);
}
process.stdout.write(JSON.stringify(token ? { Authorization: `Bearer ${token}` } : {}) + "\n");
