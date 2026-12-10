import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";
import {
  verifyWindowsPostInstallSource,
  verifyWindowsStagedSource,
} from "./windows-runtime-materialize.js";
import { verifyWindowsInstalledDependencyInventory } from "./windows-dependency-inventory.js";
import { verifyWindowsInstalledDependencyContent } from "./windows-dependency-content.js";

function reject() {
  throw new Error("WINDOWS_UPDATE_DEPENDENCY_INSTALL_UNVERIFIED");
}

// A fixed, finite budget for slower Windows disk/antivirus conditions.
// This does not authorize a retry, registry access or partial installation.
export const WINDOWS_OFFLINE_NPM_TIMEOUT_MS = 180000;

// Never expose subprocess output, environment, paths or arbitrary error text.
export function assertWindowsOfflineNpmResult(result) {
  if (result && !result.error && result.status === 0 && !result.signal) return;
  let reason = "EXIT_UNVERIFIED";
  if (result?.error?.code === "ETIMEDOUT") reason = "TIMEOUT";
  else if (result?.error?.code === "ENOBUFS") reason = "OUTPUT_LIMIT";
  else if (result?.error) reason = "SPAWN_FAILED";
  else if (result?.signal) reason = "TERMINATED";
  else if (Number.isInteger(result?.status)) reason = "NONZERO_EXIT";
  throw new Error("WINDOWS_UPDATE_DEPENDENCY_INSTALL_UNVERIFIED:" + reason);
}

function plainChain(directory) {
  if (!path.isAbsolute(directory) || path.resolve(directory) !== directory)
    reject();
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  const normalize = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (normalize(fs.realpathSync.native(directory)) !== normalize(directory))
    reject();
}

// Fixed invocation contract. No registry fallback, package scripts, bin
// links, network access, shell or inherited npm/user configuration.
export function windowsOfflineNpmArguments(
  cli,
  cache,
  userConfig,
  globalConfig,
) {
  const normalize = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (
    normalize(path.resolve(userConfig)) ===
    normalize(path.resolve(globalConfig))
  )
    reject();
  return [
    cli,
    "ci",
    "--offline",
    "--omit=dev",
    "--ignore-scripts",
    "--bin-links=false",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org/",
    "--cache=" + cache,
    "--userconfig=" + userConfig,
    "--globalconfig=" + globalConfig,
  ];
}

// Read-only joint gate, called after npm exits, under the same local lock.
// Identity inventory is not proof of dependency contents or native ACLs.
export function verifyWindowsOfflineDependencyReadback(
  archive,
  verifiedManifest,
  stage,
) {
  const source = verifyWindowsPostInstallSource(
    archive,
    verifiedManifest,
    stage,
  );
  const inventory = verifyWindowsInstalledDependencyInventory(
    archive,
    verifiedManifest,
    stage,
  );
  return {
    ...source,
    ...inventory,
    protectedStageVerified: false,
    dependencyContentVerified: false,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}

// Stronger readback for the installed candidate. Both signed source and
// locked dependency contents must match; neither is native process evidence.
export function verifyWindowsOfflineDependencyContentReadback(
  archive,
  verifiedManifest,
  privateRoot,
  candidateName,
) {
  const content = verifyWindowsInstalledDependencyContent(
    archive,
    verifiedManifest,
    privateRoot,
    candidateName,
  );
  const stage = path.join(privateRoot, "stages", candidateName);
  const source = verifyWindowsPostInstallSource(
    archive,
    verifiedManifest,
    stage,
  );
  return {
    ...source,
    ...content,
    protectedStageVerified: false,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}

// Local native updater only. The caller must independently hold the
// exclusive lock and verify ACLs of the machine root, fixed cache, Node
// executable and its npm distribution. Never expose this as a gateway tool.
// Cache provisioning is a separate trusted operation. Missing cache entries
// fail offline rather than contacting a registry or installing scripts.
export function installWindowsOfflineDependencies(
  archive,
  verifiedManifest,
  privateRoot,
  candidateName,
) {
  if (
    process.platform !== "win32" ||
    process.versions.node.split(".")[0] !== "24"
  )
    reject();
  if (
    typeof candidateName !== "string" ||
    candidateName.length !== 57 ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(candidateName)
  )
    reject();
  plainChain(privateRoot);
  const stages = path.join(privateRoot, "stages");
  const cache = path.join(privateRoot, "npm-cache");
  const downloads = path.join(privateRoot, "downloads");
  const stage = path.join(stages, candidateName);
  for (const directory of [stages, cache, downloads, stage])
    plainChain(directory);
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  if (
    inspected.entries.some(
      (entry) =>
        entry.name.toLowerCase().split("/").includes(".npmrc") ||
        entry.name.toLowerCase().split("/")[1] === "node_modules",
    )
  )
    reject();
  verifyWindowsStagedSource(archive, verifiedManifest, stage);

  const node = process.execPath;
  const nodeDir = path.dirname(node);
  const cli = path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js");
  plainChain(path.dirname(cli));
  for (const file of [node, cli]) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) reject();
  }
  // A new private scratch directory, never a caller-provided config or
  // user profile. Preserve failure evidence; no recursive cleanup here.
  const scratch = fs.mkdtempSync(path.join(downloads, "npm-preflight-"));
  const userConfig = path.join(scratch, "user.npmrc");
  const globalConfig = path.join(scratch, "global.npmrc");
  fs.writeFileSync(userConfig, "", { flag: "wx" });
  fs.writeFileSync(globalConfig, "", { flag: "wx" });
  const systemRoot = process.env.SystemRoot;
  if (typeof systemRoot !== "string" || !/^[A-Za-z]:\\[^\\]+$/.test(systemRoot))
    reject();
  plainChain(systemRoot);
  const result = spawnSync(
    node,
    windowsOfflineNpmArguments(cli, cache, userConfig, globalConfig),
    {
      cwd: stage,
      timeout: WINDOWS_OFFLINE_NPM_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      shell: false,
      windowsHide: true,
      env: {
        SystemRoot: systemRoot,
        PATH: nodeDir,
        HOME: scratch,
        USERPROFILE: scratch,
        TEMP: scratch,
        TMP: scratch,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  assertWindowsOfflineNpmResult(result);
  plainChain(path.join(stage, "node_modules"));
  return {
    ...verifyWindowsOfflineDependencyContentReadback(
      archive,
      verifiedManifest,
      privateRoot,
      candidateName,
    ),
    offlineNpmExitVerified: true,
  };
}
