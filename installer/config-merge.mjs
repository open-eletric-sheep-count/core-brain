// A config.json the user already has is joined with the shipped one, never replaced: a key the user
// lacks comes in, a key the user has keeps the user's value. A list is a value: the user's list stays
// whole, so an entry the user removed does not come back on the next update.

export const CONFIG_FILE_NAME = "config.json";

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function mergeConfig(user, shipped) {
  const merged = structuredClone(user);
  for (const [key, value] of Object.entries(shipped)) {
    if (!(key in merged)) merged[key] = structuredClone(value);
    else if (isPlainObject(merged[key]) && isPlainObject(value)) merged[key] = mergeConfig(merged[key], value);
  }
  return merged;
}

function parseObject(bytes) {
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * What to write over the user's file: null keeps the file untouched (nothing new to add, or the user's
 * file is not a JSON object the installer could join without losing it).
 */
export function mergedConfigBytes(userBytes, shippedBytes) {
  const user = parseObject(userBytes);
  const shipped = parseObject(shippedBytes);
  if (!user || !shipped) return null;
  const merged = mergeConfig(user, shipped);
  if (JSON.stringify(merged) === JSON.stringify(user)) return null;
  return Buffer.from(JSON.stringify(merged, null, 2) + "\n");
}
