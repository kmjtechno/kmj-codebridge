import fs from "node:fs";
import path from "node:path";
import { readWindowsUpdateJournalFile } from "./windows-update-journal-storage.js";
import { assertWindowsUpdateLockHeld } from "./windows-update-lock.js";

function reject() {
  throw new Error("WINDOWS_UPDATE_MARKER_UNVERIFIED");
}

function ordinaryDirectory(directory) {
  const stat = fs.lstatSync(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(directory)) !== fold(directory)) reject();
  return stat;
}

function sameDirectory(before, directory) {
  const after = ordinaryDirectory(directory);
  if (before.dev !== after.dev || before.ino !== after.ino) reject();
}

// Canonical representation shared by create-only writing and exact readback.
// The trusted caller must derive candidate identity from the journal.
export function windowsReleaseMarkerBytes(candidate) {
  return Buffer.from(
    JSON.stringify({
      schema: 1,
      revision: candidate.revision,
      sequence: candidate.sequence,
      manifestSha256: candidate.manifestSha256,
      archiveSha256: candidate.archiveSha256,
      archiveBytes: candidate.archiveBytes,
      ...(candidate.nativePairManifestSha256
        ? {
            nativePairManifestSha256: candidate.nativePairManifestSha256,
            nativePairCandidateName: candidate.nativePairCandidateName,
            nativeRuntimeCandidateName: candidate.nativeRuntimeCandidateName,
          }
        : {}),
    }) + "\n",
    "utf8",
  );
}

// Local-only finalization primitive. The trusted native adapter owns the
// exclusive transaction lock and independently verifies the ACL, durable
// reservation, signed archive and installed dependency/import evidence.
// This marker is NOT proof of a live process or authorization to restart.
export function writeWindowsReservedReleaseMarker(
  privateRoot,
  candidateName,
  expectedJournalSha,
  plan,
  binding,
) {
  if (
    typeof privateRoot !== "string" ||
    !path.isAbsolute(privateRoot) ||
    path.resolve(privateRoot) !== privateRoot ||
    typeof candidateName !== "string" ||
    candidateName.length !== 57 ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(candidateName) ||
    typeof expectedJournalSha !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedJournalSha) ||
    plan?.state !== "NEW_SIGNED_RELEASE_CANDIDATE" ||
    typeof plan.revision !== "string" ||
    !candidateName.startsWith("candidate-" + plan.revision + "-")
  )
    reject();

  // Native V2 callers must supply the existing trusted local transaction's
  // scope and its live in-process lock capability. Legacy Studio-only
  // runtime markers retain their original restricted scope.
  const journal = () => {
    const observed = readWindowsUpdateJournalFile(privateRoot);
    const row = observed.row;
    const native =
      row.state === "PENDING" &&
      row.candidate.nativePairManifestSha256 !== undefined;
    if (native) {
      assertWindowsUpdateLockHeld(privateRoot, binding?.capability);
      if (row.device !== binding?.device || row.project !== binding?.project)
        reject();
    }
    if (
      observed.sha256 !== expectedJournalSha ||
      row.state !== "PENDING" ||
      (!native &&
        (row.device !== "kmj-kmj-calibration-studio-desktop-5fvjmet" ||
          row.project !== "kmj-calibration-studio")) ||
      row.active.revision !== plan.runningRevision ||
      row.candidate.sequence !== plan.sequence ||
      row.candidate.revision !== plan.revision ||
      row.candidate.manifestSha256 !== plan.manifestSha256 ||
      row.candidate.archiveSha256 !== plan.archiveSha256 ||
      row.candidate.archiveBytes !== plan.archiveBytes ||
      (native &&
        (row.candidate.nativeRuntimeCandidateName !== candidateName ||
          row.candidate.nativePairManifestSha256 !==
            plan.nativePairManifestSha256 ||
          row.candidate.nativePairCandidateName !==
            plan.nativePairCandidateName ||
          row.candidate.nativeRuntimeCandidateName !==
            plan.nativeRuntimeCandidateName))
    )
      reject();
    return row.candidate;
  };

  const candidate = journal();
  const lock = path.join(privateRoot, "update-transaction.lock");
  const stages = path.join(privateRoot, "stages");
  const stage = path.join(stages, candidateName);
  const rootIdentity = ordinaryDirectory(privateRoot);
  const lockIdentity = ordinaryDirectory(lock);
  const stagesIdentity = ordinaryDirectory(stages);
  const stageIdentity = ordinaryDirectory(stage);
  const unchanged = () => {
    sameDirectory(rootIdentity, privateRoot);
    sameDirectory(lockIdentity, lock);
    sameDirectory(stagesIdentity, stages);
    sameDirectory(stageIdentity, stage);
    journal();
  };
  unchanged();
  const bytes = windowsReleaseMarkerBytes(candidate);
  const marker = path.join(stage, ".codebridge-release.json");
  // Exclusive creation: never replace or delete an existing marker. A
  // failed write/readback stays for owner reconciliation with the journal.
  const fd = fs.openSync(marker, "wx+", 0o600);
  try {
    const first = fs.fstatSync(fd, { bigint: true });
    if (!first.isFile() || first.nlink !== 1n || first.size !== 0n) reject();
    if (fs.writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) reject();
    fs.fsyncSync(fd);
    const readback = Buffer.alloc(bytes.length);
    if (fs.readSync(fd, readback, 0, bytes.length, 0) !== bytes.length)
      reject();
    const current = fs.fstatSync(fd, { bigint: true });
    const linked = fs.lstatSync(marker, { bigint: true });
    if (
      !current.isFile() ||
      !linked.isFile() ||
      current.nlink !== 1n ||
      linked.nlink !== 1n ||
      first.dev !== current.dev ||
      first.ino !== current.ino ||
      current.dev !== linked.dev ||
      current.ino !== linked.ino ||
      current.size !== BigInt(bytes.length) ||
      linked.size !== current.size ||
      linked.mtimeNs !== current.mtimeNs ||
      !readback.equals(bytes)
    )
      reject();
    unchanged();
    return {
      state: "RESERVED_RELEASE_MARKER_WRITTEN",
      revision: candidate.revision,
      sequence: candidate.sequence,
      markerReadbackVerified: true,
      markerFileSyncVerified: true,
      nativeDurabilityVerified: false,
      activationAttempted: false,
      restartAuthorized: false,
      healthyActivationVerified: false,
    };
  } finally {
    fs.closeSync(fd);
  }
}
