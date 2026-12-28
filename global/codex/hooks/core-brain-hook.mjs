// Codex command hook: hands its input to the core-brain service and prints the answer.
// Fails open: with the service down, or the key refused, Codex gets an empty answer and goes on.
// Usage: node core-brain-hook.mjs <port> <service-token file>
import { readFileSync } from 'node:fs';

const port = Number(process.argv[2]) || 7130;

function authorization() {
  try {
    return { authorization: `Bearer ${readFileSync(process.argv[3], 'utf8').trim()}` };
  } catch {
    return {};
  }
}

let answer = '{}';
try {
  const response = await fetch(`http://127.0.0.1:${port}/hook/codex/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authorization() },
    body: readFileSync(0, 'utf8'),
    signal: AbortSignal.timeout(20000),
  });
  if (response.ok) answer = await response.text();
  else console.error(`[core-brain] Codex hook: the service answered ${response.status}: ${await response.text()}`);
} catch (error) {
  console.error(`[core-brain] Codex hook: service not reached on port ${port}: ${error.message ?? error}`);
}
process.stdout.write(answer + '\n');
