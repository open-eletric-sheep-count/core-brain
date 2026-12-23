// The embedding runtime: the one npm package the memory engine needs, pinned by the plugin's package.json,
// kept outside every CLI folder so an update of a CLI never removes it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function runtimePackage(pluginsDir) {
  const manifest = JSON.parse(readFileSync(path.join(pluginsDir, "core-brain", "package.json"), "utf8"));
  const [name, version] = Object.entries(manifest.dependencies)[0];
  return { name, version };
}

export function installRuntime({ pluginsDir, runtimeDir, dryRun }) {
  const { name, version } = runtimePackage(pluginsDir);
  const installed = path.join(runtimeDir, "node_modules", ...name.split("/"), "package.json");
  if (existsSync(installed) && JSON.parse(readFileSync(installed, "utf8")).version === version) {
    return `${name}@${version} already in ${runtimeDir}`;
  }
  if (dryRun) return `would install ${name}@${version} into ${runtimeDir}`;
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npm, ["install", "--prefix", runtimeDir, "--cache", path.join(os.tmpdir(), "core-brain-npm-cache"),
    "--no-audit", "--no-fund", `${name}@${version}`], { stdio: "inherit", shell: process.platform === "win32" });
  return `${name}@${version} installed into ${runtimeDir}`;
}
