import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { verifyWindowsOfflineDependencyContentReadback } from "./windows-offline-dependencies.js";

const PROBE = `
import { agentSchema } from "./src/config.js";
import { startAgent } from "./src/agent.js";
import { createWindowsSupervisorHandler } from "./src/windows-supervisor.js";
import { windowsSupervisorRequest } from "./src/supervisor-client.js";
if (typeof agentSchema.safeParse !== "function" ||
    typeof startAgent !== "function" ||
    typeof createWindowsSupervisorHandler !== "function" ||
    typeof windowsSupervisorRequest !== "function" ||
    process.versions.node.split(".")[0] !== "24") process.exit(2);
process.stdout.write("KMJ_WINDOWS_RUNTIME_IMPORTS_PASS");
`;

function reject() {
  throw new Error("WINDOWS_UPDATE_RUNTIME_IMPORTS_UNVERIFIED");
}

// Owner-local only. Caller independently admits native ACLs, Node provenance
// and the exclusive updater lock. No live config, service start, or gateway
// request. Reverify signed source and dependency bytes before and after the
// isolated import probe. An import receipt alone never authorizes activation.
export function verifyWindowsInstalledRuntimeImports(
  archive,
  manifest,
  privateRoot,
  candidateName,
) {
  if (
    process.platform !== "win32" ||
    process.versions.node.split(".")[0] !== "24" ||
    manifest?.nodeMajor !== 24
  )
    reject();
  const verify = () =>
    verifyWindowsOfflineDependencyContentReadback(
      archive,
      manifest,
      privateRoot,
      candidateName,
    );
  const before = verify();
  if (
    before.postInstallSourceVerified !== true ||
    before.dependencyInventoryVerified !== true ||
    before.dependencyContentVerified !== true
  )
    reject();
  const stage = path.join(privateRoot, "stages", candidateName);
  const scratchRoot = path.join(privateRoot, "downloads");
  const stat = fs.lstatSync(scratchRoot);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync.native(scratchRoot).toLowerCase() !==
      scratchRoot.toLowerCase()
  )
    reject();
  const scratch = fs.mkdtempSync(path.join(scratchRoot, "imports-"));
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-"],
    {
      cwd: stage,
      input: PROBE,
      encoding: "utf8",
      timeout: 20000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      shell: false,
      env: {
        SystemRoot: "C:\\Windows",
        PATH: path.dirname(process.execPath),
        HOME: scratch,
        USERPROFILE: scratch,
        TEMP: scratch,
        TMP: scratch,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (
    result.error ||
    result.status !== 0 ||
    result.signal ||
    result.stdout !== "KMJ_WINDOWS_RUNTIME_IMPORTS_PASS" ||
    result.stderr !== ""
  )
    reject();
  const after = verify();
  if (
    after.revision !== before.revision ||
    after.sequence !== before.sequence ||
    after.postInstallSourceVerified !== true ||
    after.dependencyInventoryVerified !== true ||
    after.dependencyContentVerified !== true
  )
    reject();
  return {
    ...after,
    runtimeImportsVerified: true,
    protectedStageVerified: false,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}
