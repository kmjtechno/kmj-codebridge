// Fail-closed macOS native signed updater module.
// Enforces LaunchAgent identity, private per-user root permissions, Ed25519
// manifest signatures, monotonic sequence checks, idle-only swaps, and
// automatic rollback. Never promotes synthetic checks into live pilot approval.
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_UPDATE_FEED_URL,
  isAllowedUpdateUrl,
  resolveAssetKey,
  rollbackBinary,
  stageAndSwapBinary,
  verifyArtifactSha256,
  verifyEd25519Manifest,
} from "./v5-updater.js";

export const MACOS_LAUNCH_AGENT_LABEL = "com.kmjtechno.codebridge";
export const MACOS_NATIVE_UPDATER_SCHEMA =
  "kmj.codebridge.macos-native-updater.v1";

const SUPPORTED_ARCHES = new Set(["arm64", "x64"]);

export function verifyMacosPrivateRoot(
  rootDir,
  {
    expectedUid = process.getuid?.(),
    lstatSync = fs.lstatSync,
    realpathSync = fs.realpathSync,
  } = {},
) {
  if (
    typeof rootDir !== "string" ||
    !path.isAbsolute(rootDir) ||
    /[\x00-\x1f"\x7f]/u.test(rootDir)
  ) {
    return { ok: false, reason: "MACOS_PRIVATE_ROOT_INVALID_PATH" };
  }
  try {
    const stat = lstatSync(rootDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      return { ok: false, reason: "MACOS_PRIVATE_ROOT_NOT_DIRECTORY" };
    }
    if ((stat.mode & 0o077) !== 0) {
      return { ok: false, reason: "MACOS_PRIVATE_ROOT_PERMISSIONS_UNSAFE" };
    }
    if (Number.isSafeInteger(expectedUid) && stat.uid !== expectedUid) {
      return { ok: false, reason: "MACOS_PRIVATE_ROOT_OWNER_MISMATCH" };
    }
    if (realpathSync(rootDir) !== rootDir) {
      return { ok: false, reason: "MACOS_PRIVATE_ROOT_CANONICAL_MISMATCH" };
    }
    return { ok: true, rootDir };
  } catch {
    return { ok: false, reason: "MACOS_PRIVATE_ROOT_UNREACHABLE" };
  }
}

export function evaluateMacosNativeUpdateReadiness({
  platform = process.platform,
  arch = process.arch,
  privateRootVerified = false,
  launchAgentInstalled = false,
  launchAgentActive = false,
  signedManifestVerified = false,
  activeJobs = null,
  queuedJobs = null,
  rollbackBackupVerified = false,
  currentSequence = null,
  targetSequence = null,
} = {}) {
  const blockers = [];
  if (platform !== "darwin") {
    blockers.push("MACOS_PLATFORM_REQUIRED");
  }
  if (!SUPPORTED_ARCHES.has(arch)) {
    blockers.push("MACOS_ARCH_UNSUPPORTED");
  }
  if (privateRootVerified !== true) {
    blockers.push("MACOS_PRIVATE_ROOT_UNVERIFIED");
  }
  if (launchAgentInstalled !== true) {
    blockers.push("MACOS_LAUNCH_AGENT_NOT_INSTALLED");
  }
  if (launchAgentActive !== true) {
    blockers.push("MACOS_LAUNCH_AGENT_NOT_ACTIVE");
  }
  if (signedManifestVerified !== true) {
    blockers.push("MACOS_SIGNED_MANIFEST_UNVERIFIED");
  }
  if (
    !Number.isSafeInteger(activeJobs) ||
    activeJobs !== 0 ||
    !Number.isSafeInteger(queuedJobs) ||
    queuedJobs !== 0
  ) {
    blockers.push("MACOS_AGENT_NOT_IDLE");
  }
  if (
    !Number.isSafeInteger(currentSequence) ||
    currentSequence < 0 ||
    !Number.isSafeInteger(targetSequence) ||
    targetSequence <= currentSequence
  ) {
    blockers.push("MACOS_SEQUENCE_NOT_ADVANCING");
  }
  if (rollbackBackupVerified !== true) {
    blockers.push("MACOS_ROLLBACK_BACKUP_UNVERIFIED");
  }

  return Object.freeze({
    schema: MACOS_NATIVE_UPDATER_SCHEMA,
    platform: "darwin",
    launchAgentLabel: MACOS_LAUNCH_AGENT_LABEL,
    state: blockers.length === 0 ? "READY_FOR_SIGNED_SWAP" : "BLOCKED",
    livePilotVerified: false,
    activationAuthorized: false,
    blockers: Object.freeze(blockers),
  });
}

export async function runMacosSignedUpdate({
  manifest,
  publicKeyPem,
  currentVersion = "5.0.0",
  currentSequence,
  binaryPath,
  stagedBinaryPath,
  arch = process.arch,
  activeJobs,
  queuedJobs = 0,
  healthCheck,
  platform = "darwin",
  feedUrl = DEFAULT_UPDATE_FEED_URL,
} = {}) {
  if (platform !== "darwin") {
    return { ok: false, action: "macos_platform_required" };
  }
  if (!SUPPORTED_ARCHES.has(arch)) {
    return { ok: false, action: "unsupported_arch", arch };
  }
  if (!isAllowedUpdateUrl(feedUrl)) {
    return { ok: false, action: "unsafe_feed_url", feedUrl };
  }
  if (
    !Number.isSafeInteger(activeJobs) ||
    activeJobs < 0 ||
    !Number.isSafeInteger(queuedJobs) ||
    queuedJobs < 0
  ) {
    return { ok: false, action: "update_guard_required" };
  }
  if (activeJobs > 0 || queuedJobs > 0) {
    return { ok: true, action: "deferred_busy", activeJobs, queuedJobs };
  }
  if (typeof healthCheck !== "function") {
    return { ok: false, action: "update_guard_required" };
  }
  if (!Number.isSafeInteger(currentSequence) || currentSequence < 0) {
    return { ok: false, action: "invalid_update_identity" };
  }

  const sigCheck = verifyEd25519Manifest(manifest, publicKeyPem);
  if (!sigCheck.ok) {
    return { ok: false, action: "signature_rejected", reason: sigCheck.reason };
  }

  const latestVersion = manifest?.version;
  const latestSequence = manifest?.sequence;
  if (
    !Number.isSafeInteger(latestSequence) ||
    latestSequence < 1 ||
    typeof latestVersion !== "string" ||
    !latestVersion.trim()
  ) {
    return { ok: false, action: "invalid_manifest" };
  }
  if (latestSequence < currentSequence) {
    return { ok: false, action: "rollback_rejected" };
  }

  const assetKey = resolveAssetKey("darwin", arch);
  const asset = manifest?.assets?.[assetKey];
  if (!asset || !asset.url || !asset.sha256) {
    return { ok: false, action: "asset_not_found", assetKey, latestVersion };
  }
  if (!isAllowedUpdateUrl(asset.url)) {
    return { ok: false, action: "unsafe_asset_url", url: asset.url };
  }
  if (!/^[a-f0-9]{64}$/i.test(asset.sha256)) {
    return { ok: false, action: "invalid_manifest" };
  }

  if (latestSequence === currentSequence) {
    if (
      latestVersion !== currentVersion ||
      typeof binaryPath !== "string" ||
      !fs.existsSync(binaryPath) ||
      !verifyArtifactSha256(binaryPath, asset.sha256).ok
    ) {
      return { ok: false, action: "sequence_identity_mismatch" };
    }
    return { ok: true, action: "up_to_date", latestVersion, latestSequence };
  }

  if (
    typeof stagedBinaryPath !== "string" ||
    !fs.existsSync(stagedBinaryPath)
  ) {
    return { ok: false, action: "staged_binary_missing" };
  }
  const hashCheck = verifyArtifactSha256(stagedBinaryPath, asset.sha256);
  if (!hashCheck.ok) {
    return { ok: false, action: "sha256_mismatch", reason: hashCheck.reason };
  }

  const backupPath = `${binaryPath}.old`;
  const swap = stageAndSwapBinary({
    currentBinaryPath: binaryPath,
    stagedBinaryPath,
    backupPath,
    platform: "darwin",
  });
  if (!swap.ok) {
    return { ok: false, action: "swap_failed", reason: swap.reason };
  }

  let healthy = false;
  try {
    healthy = (await healthCheck(binaryPath)) === true;
  } catch {
    healthy = false;
  }
  if (!healthy) {
    const rb = swap.backupPath
      ? rollbackBinary({
          currentBinaryPath: binaryPath,
          backupPath: swap.backupPath,
        })
      : { ok: false, reason: "NO_BACKUP" };
    return {
      ok: false,
      action: "rolled_back",
      rollbackOk: rb.ok,
      fromVersion: currentVersion,
      attemptedVersion: latestVersion,
    };
  }

  return {
    ok: true,
    action: "updated",
    platform: "darwin",
    launchAgentLabel: MACOS_LAUNCH_AGENT_LABEL,
    fromVersion: currentVersion,
    toVersion: latestVersion,
    sequence: latestSequence,
    assetKey,
    sha256: hashCheck.sha256,
    backupPath: swap.backupPath,
    livePilotVerified: false,
  };
}
