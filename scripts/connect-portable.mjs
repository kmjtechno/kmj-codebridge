#!/usr/bin/env node
// Local, read-only project selection. The runtime and the project are distinct.
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runV5Cli } from "../src/v5-cli.js";

const bundle = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));

async function selectProject() {
  const opts = {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 8192,
  };
  if (process.platform === "win32") {
    const ps = path.join(
      process.env.SystemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    return execFileSync(
      ps,
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Choose a project to connect to KMJ CodeBridge'; if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.SelectedPath) }",
      ],
      opts,
    );
  }
  if (process.platform === "darwin")
    return execFileSync(
      "/usr/bin/osascript",
      [
        "-e",
        'POSIX path of (choose folder with prompt "Choose a project for KMJ CodeBridge")',
      ],
      opts,
    ).trimEnd();
  if (
    (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) &&
    fs.existsSync("/usr/bin/zenity")
  )
    return execFileSync(
      "/usr/bin/zenity",
      [
        "--file-selection",
        "--directory",
        "--title=Choose a project for KMJ CodeBridge",
      ],
      opts,
    ).trimEnd();
  if (!process.stdin.isTTY) throw new Error("PROJECT_REQUIRED");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question("Project folder (absolute path): ");
  } finally {
    rl.close();
  }
}

function contains(parent, child) {
  const rel = path.relative(parent, child);
  return (
    !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
  );
}

async function setup() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") return runV5Cli(["--help"]);
  if (args.length > 1) throw new Error("ONE_PROJECT_REQUIRED");
  const choice = args[0] ?? (await selectProject());
  if (!choice) return;
  if (!path.isAbsolute(choice))
    throw new Error("ABSOLUTE_PROJECT_PATH_REQUIRED");
  const root = fs.realpathSync(choice);
  if (
    !fs.statSync(root).isDirectory() ||
    contains(bundle, root) ||
    contains(root, bundle)
  )
    throw new Error("SELECT_SEPARATE_PROJECT_FOLDER");
  const result = await runV5Cli(["up", root]);
  if (!result.ok) process.exitCode = 1;
}
setup().catch((err) => {
  console.error(
    /^[A-Z][A-Z0-9_]{2,70}$/.test(err.message)
      ? err.message
      : "Setup stopped. Check folder access and pairing availability.",
  );
  process.exitCode = 1;
});
