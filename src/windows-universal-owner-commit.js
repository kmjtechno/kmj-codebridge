// Reviewed atomic commit and rollback engine for universal Windows owner-signed
// staging files produced by scripts/windows/stage-universal-owner-signed-runtime.mjs.
// Never prints secrets, tokens, or lease bytes. Fails closed on any ACL, hash,
// scope, or post-commit verification mismatch and rolls back to exact originals.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { verifyWindowsNtfsAclDescriptor } from "./windows-ntfs-acl-verify.js";

const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_STAGE_BYTES = 256 * 1024;

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

function readRegularBytes(filePath) {
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    fail("WINDOWS_OWNER_COMMIT_FILE_UNSAFE");
  }
  if (st.size <= 0 || st.size > MAX_STAGE_BYTES) {
    fail("WINDOWS_OWNER_COMMIT_SIZE_INVALID");
  }
  return fs.readFileSync(filePath);
}

function writeSyncedTemp(targetPath, data, suffix) {
  const tmpPath = `${targetPath}.${suffix}`;
  const fd = fs.openSync(
    tmpPath,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0),
    0o600,
  );
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return tmpPath;
}

export function commitUniversalWindowsOwnerStage({
  configPath,
  leasePath,
  configStagePath,
  leaseStagePath,
  expectedCurrentConfigSha256,
  expectedStagedConfigSha256,
  expectedStagedLeaseSha256,
  expectedOwnerSid,
  aclDescriptors,
  ownerConfirmed,
  agentIdleOrStopped,
  postCommitVerify,
} = {}) {
  if (ownerConfirmed !== true) {
    fail("WINDOWS_OWNER_CONFIRMATION_REQUIRED");
  }
  if (agentIdleOrStopped !== true) {
    fail("WINDOWS_AGENT_MUST_BE_STOPPED_OR_IDLE");
  }
  if (
    typeof configPath !== "string" ||
    typeof leasePath !== "string" ||
    typeof configStagePath !== "string" ||
    typeof leaseStagePath !== "string" ||
    !SHA256_RE.test(expectedCurrentConfigSha256 ?? "") ||
    !SHA256_RE.test(expectedStagedConfigSha256 ?? "") ||
    !SHA256_RE.test(expectedStagedLeaseSha256 ?? "")
  ) {
    fail("WINDOWS_OWNER_COMMIT_INPUT_INVALID");
  }

  // Verify NTFS ACLs on base dir, state dir, and both staged files before I/O.
  if (!aclDescriptors || typeof aclDescriptors !== "object") {
    fail("WINDOWS_ACL_UNVERIFIED");
  }
  for (const key of ["baseDir", "stateDir", "configStage", "leaseStage"]) {
    verifyWindowsNtfsAclDescriptor(aclDescriptors[key], { expectedOwnerSid });
  }

  const currentConfigBytes = readRegularBytes(configPath);
  if (sha256(currentConfigBytes) !== expectedCurrentConfigSha256) {
    fail("WINDOWS_OWNER_CONFIG_CONCURRENT_MUTATION");
  }

  const stagedConfigBytes = readRegularBytes(configStagePath);
  if (sha256(stagedConfigBytes) !== expectedStagedConfigSha256) {
    fail("WINDOWS_OWNER_STAGED_CONFIG_HASH_MISMATCH");
  }

  const stagedLeaseBytes = readRegularBytes(leaseStagePath);
  if (sha256(stagedLeaseBytes) !== expectedStagedLeaseSha256) {
    fail("WINDOWS_OWNER_STAGED_LEASE_HASH_MISMATCH");
  }

  // Structural invariants: ensure same device/tenant/projects and signed mode.
  let currentCfg;
  let stagedCfg;
  try {
    currentCfg = JSON.parse(currentConfigBytes.toString("utf8"));
    stagedCfg = JSON.parse(stagedConfigBytes.toString("utf8"));
  } catch {
    fail("WINDOWS_OWNER_CONFIG_JSON_INVALID");
  }
  if (
    !currentCfg ||
    !stagedCfg ||
    stagedCfg.id !== currentCfg.id ||
    stagedCfg.tenant !== currentCfg.tenant ||
    stagedCfg.stateDir !== currentCfg.stateDir ||
    JSON.stringify(stagedCfg.projects) !==
      JSON.stringify(currentCfg.projects) ||
    stagedCfg.license?.mode !== "signed" ||
    stagedCfg.license?.fallbackToFree !== false
  ) {
    fail("WINDOWS_OWNER_COMMIT_SCOPE_MISMATCH");
  }

  const hadPreviousLease = fs.existsSync(leasePath);
  const previousLeaseBytes = hadPreviousLease
    ? readRegularBytes(leasePath)
    : null;

  const stamp = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const configBackup = writeSyncedTemp(
    configPath,
    currentConfigBytes,
    `pre-commit-${stamp}.bak`,
  );
  const leaseBackup = hadPreviousLease
    ? writeSyncedTemp(leasePath, previousLeaseBytes, `pre-commit-${stamp}.bak`)
    : null;

  const pendingLease = writeSyncedTemp(
    leasePath,
    stagedLeaseBytes,
    `pending-${stamp}.tmp`,
  );
  const pendingConfig = writeSyncedTemp(
    configPath,
    stagedConfigBytes,
    `pending-${stamp}.tmp`,
  );

  try {
    fs.renameSync(pendingLease, leasePath);
    fs.renameSync(pendingConfig, configPath);

    const observedLease = readRegularBytes(leasePath);
    const observedConfig = readRegularBytes(configPath);
    if (
      sha256(observedLease) !== expectedStagedLeaseSha256 ||
      sha256(observedConfig) !== expectedStagedConfigSha256
    ) {
      fail("WINDOWS_OWNER_POST_COMMIT_READBACK_MISMATCH");
    }
    if (typeof postCommitVerify === "function") {
      postCommitVerify({
        configSha256: expectedStagedConfigSha256,
        leaseSha256: expectedStagedLeaseSha256,
      });
    }
  } catch (err) {
    // Atomic rollback to exact original bytes.
    const rollbackConfig = writeSyncedTemp(
      configPath,
      currentConfigBytes,
      `rollback-${stamp}.tmp`,
    );
    fs.renameSync(rollbackConfig, configPath);
    if (hadPreviousLease && previousLeaseBytes) {
      const rollbackLease = writeSyncedTemp(
        leasePath,
        previousLeaseBytes,
        `rollback-${stamp}.tmp`,
      );
      fs.renameSync(rollbackLease, leasePath);
    } else if (fs.existsSync(leasePath)) {
      fs.unlinkSync(leasePath);
    }
    for (const leftover of [pendingLease, pendingConfig]) {
      if (fs.existsSync(leftover)) {
        fs.unlinkSync(leftover);
      }
    }
    return {
      state: "ROLLED_BACK",
      reason: err?.code || "POST_COMMIT_VERIFY_FAILED",
      restoredConfigSha256: expectedCurrentConfigSha256,
      configBackupName: path.basename(configBackup),
      leaseBackupName: leaseBackup ? path.basename(leaseBackup) : null,
      secretOutput: "NONE",
    };
  }

  return {
    state: "COMMITTED",
    committedConfigSha256: expectedStagedConfigSha256,
    committedLeaseSha256: expectedStagedLeaseSha256,
    configBackupName: path.basename(configBackup),
    leaseBackupName: leaseBackup ? path.basename(leaseBackup) : null,
    secretOutput: "NONE",
  };
}
