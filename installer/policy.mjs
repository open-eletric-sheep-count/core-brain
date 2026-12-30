// The memory policy (<memory-home>/config.json): merged, never replaced.
import path from "node:path";
import { mergeConfig } from "./config-merge.mjs";
import { readJsonObject } from "./files.mjs";

function newIdentity(name) {
  return { name, private: false, hasGlobalAccess: true, inject: true };
}

export function mergedPolicy({ policyFile, pluginsDir, clients, opencodeAgents, mainClient }) {
  const policy = readJsonObject(policyFile);
  const rows = policy.agents ?? (policy.agents = []);
  if (!Array.isArray(rows) || rows.some((row) => row === null || typeof row !== "object")) {
    throw new Error("Memory policy agents must be an array of objects");
  }
  const template = readJsonObject(path.join(pluginsDir, "core-brain", "config.json"));
  // A machine without embedModel would fall back to a model whose index is not the one on disk
  // (the STALE_INDEX loop of 2026-11-18): the repository template is the one source.
  if (typeof policy.embedModel !== "string" || policy.embedModel === "") {
    if (typeof template.embedModel === "string" && template.embedModel) policy.embedModel = template.embedModel;
  }
  // Labs (trial features) start off: a trial is switched on by hand, never by an install.
  if (typeof policy.labs !== "boolean") policy.labs = false;
  const names = rows.map((row) => row.name);
  if (new Set(names).size !== names.length) throw new Error("Memory policy contains duplicate agent identities");
  if (clients.includes("opencode")) {
    for (const row of template.agents ?? []) {
      if (!names.includes(row.name)) {
        rows.push(structuredClone(row));
        names.push(row.name);
      }
    }
  }
  const identities = [
    ...(clients.includes("opencode") ? (opencodeAgents.length ? opencodeAgents : ["ORACLE"]) : []),
    ...(clients.includes("codex") ? ["codex"] : []),
  ];
  for (const name of identities) {
    const existing = rows.find((row) => row.name === name);
    if (existing) existing.inject = true;
    else rows.push(newIdentity(name));
  }
  if (mainClient) policy.defaultClient = mainClient;
  return mergeConfig(policy, template);
}
