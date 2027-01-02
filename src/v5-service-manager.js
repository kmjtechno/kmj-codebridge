import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SERVICE_ID = "kmj-codebridge-agent";
const MACOS_LABEL = "com.kmjtechno.codebridge";
const WINDOWS_TASK_NAME = "KMJCodeBridgeAgent";

function safePath(value) {
  if (!value || /[\x00-\x1f"\x7f]/u.test(value))
    throw new Error("UNSAFE_SERVICE_PATH");
  return value;
}

function systemdPath(value) {
  return safePath(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "%%")
    .replaceAll("$", () => "$$");
}

function xml(value) {
  return safePath(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function writeRegistration(target, contents) {
  // Exclusive creation protects existing registrations, including symlinks.
  fs.writeFileSync(target, contents, { flag: "wx", mode: 0o600 });
}

export function renderSystemdUserUnit({
  entry,
  execPath,
  configPath,
  workingDirectory,
}) {
  return [
    "[Unit]",
    "Description=KMJ CodeBridge Personal Device Agent",
    "After=network-online.target",
    "",
    "[Service]",
    `ExecStart="${systemdPath(execPath)}"${entry ? ` "${systemdPath(entry)}"` : ""} agent "${systemdPath(configPath)}"`,
    `WorkingDirectory=${safePath(workingDirectory).replaceAll("%", "%%")}`,
    "Restart=always",
    "RestartSec=3",
    "NoNewPrivileges=true",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function renderMacosLaunchAgentPlist({
  execPath,
  entry,
  configPath,
  logDir,
}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${MACOS_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${xml(execPath)}</string>`,
    ...(entry ? [`    <string>${xml(entry)}</string>`] : []),
    "    <string>agent</string>",
    `    <string>${xml(configPath)}</string>`,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  <string>${xml(path.join(logDir, "agent.out.log"))}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xml(path.join(logDir, "agent.err.log"))}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function buildWindowsTaskArgs({ execPath, entry, configPath }) {
  const command = `"${safePath(execPath)}"${entry ? ` "${safePath(entry)}"` : ""} agent "${safePath(configPath)}"`;
  return [
    "/Create",
    "/SC",
    "ONLOGON",
    "/TN",
    WINDOWS_TASK_NAME,
    "/TR",
    command,
  ];
}

export function createServiceManager(options = {}) {
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const execPath = options.execPath ?? process.execPath;
  const entry = options.execPath
    ? undefined
    : fileURLToPath(new URL("./cli.js", import.meta.url));
  const configPath =
    options.configPath ??
    path.join(homeDir, ".config", "kmj-codebridge", "agent.json");
  const runCommand =
    options.runCommand ??
    ((cmd, args) =>
      execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10000,
      }));

  function unitFilePath() {
    if (platform === "linux") {
      return path.join(
        homeDir,
        ".config",
        "systemd",
        "user",
        `${SERVICE_ID}.service`,
      );
    }
    if (platform === "darwin") {
      return path.join(
        homeDir,
        "Library",
        "LaunchAgents",
        `${MACOS_LABEL}.plist`,
      );
    }
    return null;
  }

  function install() {
    if (platform === "linux") {
      const target = unitFilePath();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeRegistration(
        target,
        renderSystemdUserUnit({
          execPath,
          entry,
          configPath,
          workingDirectory: homeDir,
        }),
      );
      runCommand("systemctl", ["--user", "daemon-reload"]);
      runCommand("systemctl", [
        "--user",
        "enable",
        "--now",
        `${SERVICE_ID}.service`,
      ]);
      return {
        ok: true,
        platform,
        manager: "systemd-user",
        unitPath: target,
        requiresAdmin: false,
      };
    }

    if (platform === "darwin") {
      const target = unitFilePath();
      const logDir = path.join(homeDir, "Library", "Logs", "kmj-codebridge");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.mkdirSync(logDir, { recursive: true });
      writeRegistration(
        target,
        renderMacosLaunchAgentPlist({ execPath, entry, configPath, logDir }),
      );
      runCommand("launchctl", ["load", "-w", target]);
      return {
        ok: true,
        platform,
        manager: "launchd-user",
        unitPath: target,
        requiresAdmin: false,
      };
    }

    if (platform === "win32") {
      runCommand(
        "schtasks.exe",
        buildWindowsTaskArgs({ execPath, entry, configPath }),
      );
      runCommand("schtasks.exe", ["/Run", "/TN", WINDOWS_TASK_NAME]);
      return {
        ok: true,
        platform,
        manager: "windows-task-scheduler",
        taskName: WINDOWS_TASK_NAME,
        requiresAdmin: false,
      };
    }

    throw new Error(`UNSUPPORTED_SERVICE_PLATFORM:${platform}`);
  }

  function uninstall() {
    if (platform === "linux") {
      const target = unitFilePath();
      try {
        runCommand("systemctl", [
          "--user",
          "disable",
          "--now",
          `${SERVICE_ID}.service`,
        ]);
      } catch {
        // Ignore when unit is already stopped.
      }
      if (target && fs.existsSync(target)) fs.unlinkSync(target);
      return { ok: true, platform, manager: "systemd-user" };
    }

    if (platform === "darwin") {
      const target = unitFilePath();
      if (target && fs.existsSync(target)) {
        try {
          runCommand("launchctl", ["unload", "-w", target]);
        } catch {
          // Ignore when agent is already unloaded.
        }
        fs.unlinkSync(target);
      }
      return { ok: true, platform, manager: "launchd-user" };
    }

    if (platform === "win32") {
      runCommand("schtasks.exe", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"]);
      return { ok: true, platform, manager: "windows-task-scheduler" };
    }

    throw new Error(`UNSUPPORTED_SERVICE_PLATFORM:${platform}`);
  }

  function status() {
    if (platform === "linux") {
      const target = unitFilePath();
      const installed = Boolean(target && fs.existsSync(target));
      let active = false;
      if (installed) {
        try {
          const out = String(
            runCommand("systemctl", [
              "--user",
              "is-active",
              `${SERVICE_ID}.service`,
            ]),
          ).trim();
          active = out === "active";
        } catch {
          active = false;
        }
      }
      return { ok: true, platform, installed, active, unitPath: target };
    }

    if (platform === "darwin") {
      const target = unitFilePath();
      const installed = Boolean(target && fs.existsSync(target));
      let active = false;
      if (installed) {
        try {
          const label = `gui/${process.getuid?.()}/${MACOS_LABEL}`;
          const args = ["print", label];
          active = /state = running/.test(
            String(runCommand("launchctl", args)),
          );
        } catch {
          active = false;
        }
      }
      return {
        ok: true,
        platform,
        installed,
        active,
        unitPath: target,
      };
    }

    if (platform === "win32") {
      try {
        const out = String(
          runCommand("schtasks.exe", ["/Query", "/TN", WINDOWS_TASK_NAME]),
        );
        return {
          ok: true,
          platform,
          installed: true,
          active: /\bRunning\b/i.test(out),
          taskName: WINDOWS_TASK_NAME,
        };
      } catch {
        return {
          ok: true,
          platform,
          installed: false,
          active: false,
          taskName: WINDOWS_TASK_NAME,
        };
      }
    }

    return { ok: false, platform, installed: false, active: false };
  }

  return {
    install,
    uninstall,
    status,
    unitFilePath,
  };
}

export async function checkIdleSelfUpdate({
  currentVersion,
  currentSequence = 0,
  feedUrl = "https://kmjtechno.com/codebridge/releases/stable/latest.json",
  activeJobs = 0,
  fetchImpl = globalThis.fetch,
  verifySignature = null,
} = {}) {
  if (activeJobs > 0) {
    return { ok: true, action: "deferred_busy", activeJobs };
  }
  const res = await fetchImpl(feedUrl);
  if (!res.ok) {
    return { ok: false, action: "feed_unavailable", status: res.status };
  }
  const manifest = await res.json();
  if (typeof verifySignature !== "function")
    return { ok: false, action: "signature_required" };
  if (!(await verifySignature(manifest)))
    return { ok: false, action: "signature_rejected" };
  const latestSequence = Number(manifest.sequence ?? 0);
  if (!Number.isSafeInteger(latestSequence) || latestSequence <= 0)
    return { ok: false, action: "invalid_sequence" };
  const updateAvailable = latestSequence > currentSequence;
  return {
    ok: true,
    action: updateAvailable ? "update_ready" : "up_to_date",
    currentVersion,
    latestVersion: manifest.version ?? currentVersion,
    latestSequence,
  };
}
