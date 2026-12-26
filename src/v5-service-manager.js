import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SERVICE_ID = "kmj-codebridge-agent";
const MACOS_LABEL = "com.kmjtechno.codebridge";
const WINDOWS_TASK_NAME = "KMJCodeBridgeAgent";

export function renderSystemdUserUnit({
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
    `ExecStart="${execPath}" agent "${configPath}"`,
    `WorkingDirectory=${workingDirectory}`,
    "Restart=always",
    "RestartSec=3",
    "NoNewPrivileges=true",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function renderMacosLaunchAgentPlist({ execPath, configPath, logDir }) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${MACOS_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${execPath}</string>`,
    "    <string>agent</string>",
    `    <string>${configPath}</string>`,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  <string>${path.join(logDir, "agent.out.log")}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${path.join(logDir, "agent.err.log")}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function buildWindowsTaskArgs({ execPath, configPath }) {
  const command = `"${execPath}" agent "${configPath}"`;
  return [
    "/Create",
    "/F",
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
  const configPath =
    options.configPath ??
    path.join(homeDir, ".config", "kmj-codebridge", "agent.json");
  const runCommand =
    options.runCommand ??
    ((cmd, args) =>
      execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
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
      fs.writeFileSync(
        target,
        renderSystemdUserUnit({
          execPath,
          configPath,
          workingDirectory: homeDir,
        }),
        "utf8",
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
      fs.writeFileSync(
        target,
        renderMacosLaunchAgentPlist({ execPath, configPath, logDir }),
        "utf8",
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
        buildWindowsTaskArgs({ execPath, configPath }),
      );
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
      return {
        ok: true,
        platform,
        installed,
        active: installed,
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
          active: /Ready|Running/i.test(out),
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
  if (typeof verifySignature === "function") {
    const valid = await verifySignature(manifest);
    if (!valid) {
      return { ok: false, action: "signature_rejected" };
    }
  }
  const latestSequence = Number(manifest.sequence ?? 0);
  const updateAvailable =
    latestSequence > currentSequence && manifest.version !== currentVersion;
  return {
    ok: true,
    action: updateAvailable ? "update_ready" : "up_to_date",
    currentVersion,
    latestVersion: manifest.version ?? currentVersion,
    latestSequence,
  };
}
