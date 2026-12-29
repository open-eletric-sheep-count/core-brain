// The core-brain-mcp service (memory engine, MCP for Claude Code, the dreams' clock), always on,
// started the way each system starts a user's programs.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { atomicWrite, quotedPath } from "./files.mjs";

const NAME = "core-brain-mcp";
const LABEL = "org.oesc.core-brain-mcp";

function run(command, args) {
  execFileSync(command, args, { stdio: "ignore" });
}

// PATH is the installing shell's: the service starts the CLIs (claude -p, opencode) for the schedules, and
// neither systemd nor launchd reads the shell profile where node and those CLIs usually enter it.
function systemdUnit({ node, server, port }) {
  return `[Unit]\nDescription=core-brain MCP server (memory and skills for every agent CLI)\nRequires=${NAME}.socket\nAfter=${NAME}.socket\n\n[Service]\n`
    + `Environment="PATH=${process.env.PATH ?? ""}"\nEnvironment=CORE_BRAIN_MCP_PORT=${port}\nExecStart="${node}" "${server}"\nRestart=always\nRestartSec=5\n\n`
    + `[Install]\nWantedBy=default.target\n`;
}

function launchdPlist({ node, server, port, logDir }) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n`
    + `<plist version="1.0"><dict>\n  <key>Label</key><string>${LABEL}</string>\n`
    + `  <key>ProgramArguments</key><array><string>${node}</string><string>${server}</string></array>\n`
    + `  <key>EnvironmentVariables</key><dict><key>CORE_BRAIN_MCP_PORT</key><string>${port}</string><key>PATH</key><string>${process.env.PATH ?? ""}</string></dict>\n`
    + `  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n`
    + `  <key>StandardOutPath</key><string>${path.join(logDir, `${NAME}.log`)}</string>\n`
    + `  <key>StandardErrorPath</key><string>${path.join(logDir, `${NAME}.log`)}</string>\n</dict></plist>\n`;
}

// systemd holds the port from boot (or login) and hands it to the service, so it is never free for another
// user while the service restarts (security audit, 2026-12-27: whoever binds the port first gets the hooks).
function systemdSocket({ port }) {
  return `[Unit]\nDescription=core-brain MCP port, held between service restarts\n\n[Socket]\nListenStream=127.0.0.1:${port}\n\n`
    + `[Install]\nWantedBy=sockets.target\n`;
}

export function serviceFor(platform, home) {
  if (platform === "linux") {
    const unit = path.join(home, ".config", "systemd", "user", `${NAME}.service`);
    const socketUnit = path.join(home, ".config", "systemd", "user", `${NAME}.socket`);
    return {
      kind: "systemd",
      file: unit,
      content: systemdUnit,
      socket: { file: socketUnit, content: systemdSocket },
      start() {
        run("systemctl", ["--user", "daemon-reload"]);
        // A service from before the socket holds the port itself: it lets go before the socket takes it.
        try { run("systemctl", ["--user", "stop", `${NAME}.service`]); } catch { /* not running */ }
        run("systemctl", ["--user", "enable", "--quiet", `${NAME}.socket`, `${NAME}.service`]);
        run("systemctl", ["--user", "restart", `${NAME}.socket`]);
        run("systemctl", ["--user", "restart", `${NAME}.service`]);
      },
      remove() {
        try { run("systemctl", ["--user", "disable", "--now", `${NAME}.service`, `${NAME}.socket`]); } catch { /* not running */ }
        rmSync(unit, { force: true });
        rmSync(socketUnit, { force: true });
      },
    };
  }
  if (platform === "darwin") {
    const plist = path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
    const domain = () => `gui/${process.getuid()}`;
    return {
      kind: "launchd",
      file: plist,
      content: launchdPlist,
      start() {
        try { run("launchctl", ["bootout", `${domain()}/${LABEL}`]); } catch { /* not loaded */ }
        run("launchctl", ["bootstrap", domain(), plist]);
      },
      remove() {
        try { run("launchctl", ["bootout", `${domain()}/${LABEL}`]); } catch { /* not loaded */ }
        rmSync(plist, { force: true });
      },
    };
  }
  if (platform === "win32") {
    return {
      kind: "schtasks",
      file: null,
      content: null,
      start({ node, server, port }) {
        // A logon task has no environment of its own: the port travels in the command.
        const command = `cmd /c "set CORE_BRAIN_MCP_PORT=${port}&& ${quotedPath(node)} ${quotedPath(server)}"`;
        run("schtasks", ["/Create", "/F", "/TN", NAME, "/SC", "ONLOGON", "/TR", command]);
        run("schtasks", ["/Run", "/TN", NAME]);
      },
      remove() {
        try { run("schtasks", ["/End", "/TN", NAME]); } catch { /* not running */ }
        // /End stops only the task's cmd.exe: the node it started keeps serving (Windows runner, 2026-12-24).
        const server = "*core-brain*mcp*http.mts*";
        try {
          run("powershell", ["-NoProfile", "-Command",
            `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '${server}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`]);
        } catch { /* nothing left running */ }
        try { run("schtasks", ["/Delete", "/F", "/TN", NAME]); } catch { /* not there */ }
      },
    };
  }
  return null;
}

export function installService({ platform, home, node, pluginsDir, port, logDir, dryRun }) {
  const service = serviceFor(platform, home);
  const server = path.join(pluginsDir, "core-brain", "mcp", "http.mts");
  if (!service) return { status: `no service manager known for ${platform}: keep "${node} ${server}" running yourself` };
  if (dryRun) return { status: `would install a ${service.kind} service running ${server}` };
  const settings = { node, server, port, logDir };
  if (service.file) atomicWrite(service.file, service.content(settings));
  if (service.socket) atomicWrite(service.socket.file, service.socket.content(settings));
  service.start(settings);
  return { status: `${service.kind} service ${NAME} running at http://127.0.0.1:${port}/mcp`, file: service.file };
}

export function removeService({ platform, home }) {
  const service = serviceFor(platform, home);
  if (!service) return "no service manager known";
  if (service.file && !existsSync(service.file) && service.kind !== "schtasks") return "no service installed";
  service.remove();
  return `${service.kind} service removed`;
}
