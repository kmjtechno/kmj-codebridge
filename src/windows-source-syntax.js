import { spawnSync } from "node:child_process";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";

const REQUIRED = [
  "src/cli.js",
  "src/agent.js",
  "src/windows-supervisor.js",
  "src/supervisor-client.js",
  "src/runtime-revision.js",
];
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

// Parse signed source bytes with the running, independently trusted Node
// interpreter. No staged code is executed or imported, no npm or shell,
// and no inherited NODE_OPTIONS, credentials or package configuration.
// This is a bounded syntax check, not dependency or native runtime health.
export function checkWindowsSignedSourceSyntax(archive, verifiedManifest) {
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  for (const relative of REQUIRED) {
    const entry = inspected.entries.find(
      (item) => item.name === inspected.root + "/" + relative,
    );
    if (
      !entry ||
      entry.directory ||
      entry.data.length === 0 ||
      entry.data.length > MAX_SOURCE_BYTES
    )
      throw new Error("WINDOWS_UPDATE_REQUIRED_SOURCE_MISSING");
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "--check"],
      {
        input: entry.data,
        timeout: 10000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        shell: false,
        env: process.platform === "win32" ? { SystemRoot: "C:\\Windows" } : {},
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    if (result.error || result.status !== 0 || result.signal)
      throw new Error("WINDOWS_UPDATE_SOURCE_SYNTAX_REJECTED");
  }
  return {
    sourceSyntaxVerified: true,
    checkedEntrypoints: REQUIRED.length,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}
