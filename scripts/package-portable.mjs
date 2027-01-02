#!/usr/bin/env node
// Staging only. Production publication remains owned by the signed V3 process.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const windows = process.platform === "win32";
if (
  !["win32", "linux", "darwin"].includes(process.platform) ||
  process.versions.node.split(".")[0] !== "24"
)
  throw new Error("NODE24_PLATFORM_REQUIRED");
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();
if (
  !/^[a-f0-9]{40}$/.test(revision) ||
  (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== revision)
)
  throw new Error("SOURCE_REVISION_CHANGED");
const out = path.join(root, "dist", "portable");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(out);
const dir = path.join(out, "KMJ-CodeBridge");
fs.mkdirSync(dir);
const runtime = path.join(dir, windows ? "node.exe" : "node");
const license = path.resolve(
  path.dirname(process.execPath),
  windows ? "." : "..",
  "LICENSE",
);
fs.copyFileSync(license, path.join(dir, "NODE-LICENSE.txt"));
fs.copyFileSync(process.execPath, runtime);
fs.chmodSync(runtime, 0o755);
const files = execFileSync(
  "git",
  [
    "ls-files",
    "-z",
    "--",
    "src",
    "product",
    "scripts/connect-portable.mjs",
    "package.json",
    "package-lock.json",
    "LICENSE",
  ],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);
for (const name of files) {
  const from = path.join(root, name);
  const to = path.join(dir, name);
  if (!fs.lstatSync(from).isFile() || fs.realpathSync(from) !== from)
    throw new Error("UNEXPECTED_SOURCE_TYPE");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
}
// Install from the lock only. No package install scripts or npx at first run.
const npm = path.join(
  path.dirname(process.execPath),
  windows ? "node_modules" : "../lib/node_modules",
  "npm",
  "bin",
  "npm-cli.js",
);
execFileSync(
  process.execPath,
  [
    npm,
    "ci",
    "--omit=dev",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--no-bin-links",
  ],
  { cwd: dir, stdio: "inherit" },
);
if (windows) {
  fs.writeFileSync(
    path.join(dir, "Connect.cmd"),
    '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "NODE_OPTIONS="\r\nset "NODE_PATH="\r\n"%~dp0node.exe" "%~dp0scripts\\connect-portable.mjs"\r\nset "rc=%errorlevel%"\r\npause\r\nexit /b %rc%\r\n',
  );
} else {
  const launcher = path.join(
    dir,
    process.platform === "darwin" ? "Connect.command" : "Connect.sh",
  );
  fs.writeFileSync(
    launcher,
    '#!/bin/sh\nset -eu\nunset NODE_PATH NODE_OPTIONS\ncd -P "$(dirname "$0")"\nexec ./node scripts/connect-portable.mjs "$@"\n',
    { mode: 0o755 },
  );
}
// Smoke-test from outside the bundle, without a checkout, ambient packages or PATH tools.
const opts = {
  cwd: out,
  encoding: "utf8",
  env: { ...process.env, PATH: "", NODE_PATH: "", NODE_OPTIONS: "" },
};
const help = execFileSync(
  runtime,
  [path.join(dir, "scripts", "connect-portable.mjs"), "--help"],
  opts,
);
if (!help.includes("codebridge up")) throw new Error("BUNDLE_CLI_UNAVAILABLE");
execFileSync(
  runtime,
  [
    "--input-type=module",
    "-e",
    "await import('./KMJ-CodeBridge/src/agent.js')",
  ],
  opts,
);
const artifact =
  "codebridge-" +
  process.platform +
  "-" +
  process.arch +
  "-" +
  revision.slice(0, 12) +
  (windows ? ".zip" : ".tar.gz");
execFileSync(
  "tar",
  windows
    ? ["-a", "-cf", artifact, "KMJ-CodeBridge"]
    : ["-czf", artifact, "KMJ-CodeBridge"],
  { cwd: out },
);
const sha256 = createHash("sha256")
  .update(fs.readFileSync(path.join(out, artifact)))
  .digest("hex");
fs.writeFileSync(
  path.join(out, "candidate.json"),
  JSON.stringify(
    {
      revision,
      artifact,
      sha256,
      platform: process.platform,
      arch: process.arch,
      state: "STAGED_ONLY",
    },
    null,
    2,
  ) + "\n",
);
console.log("PORTABLE_SMOKE=PASS PUBLICATION=NONE");
