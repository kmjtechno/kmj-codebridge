import { createHash } from "node:crypto";
import { verifyReleaseManifest, verifyReleaseArchive } from "./update.js";
import {
  verifyWindowsNativeSignedPair,
  verifyWindowsNativePairBytes,
} from "./windows-native-signed-pair.js";
import { verifyNativeOwnerGrant } from "./windows-native-owner-grant.js";
import { parseWindowsUpdateJournal } from "./windows-update-journal.js";

const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const STAGE = /^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/;
const MAX_ARCHIVE = 64 * 1024 * 1024;

function reject() {
  throw new Error("WINDOWS_NATIVE_FIRST_INSTALL_UNVERIFIED");
}

// Pure canonical source proposal only. A privileged native writer must
// separately verify actual protected stage/ACL, signed owner TokenUser,
// code-signing provenance, file custody and real agent admission BEFORE it
// creates any journal, replaces a process or starts a service.
export function planWindowsNativeFirstInstallRow(
  scope,
  release,
  pairDigest,
  stages,
) {
  if (
    typeof scope?.device !== "string" ||
    !SCOPE.test(scope.device) ||
    typeof scope.project !== "string" ||
    !SCOPE.test(scope.project) ||
    !Number.isSafeInteger(release?.sequence) ||
    release.sequence < 1 ||
    typeof release.revision !== "string" ||
    !/^[a-f0-9]{40}$/.test(release.revision) ||
    typeof release.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(release.sha256) ||
    typeof release.manifestSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(release.manifestSha256) ||
    !Number.isSafeInteger(release.bytes) ||
    release.bytes < 1 ||
    release.bytes > MAX_ARCHIVE ||
    typeof pairDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(pairDigest) ||
    typeof stages?.nativePairCandidateName !== "string" ||
    !STAGE.test(stages.nativePairCandidateName) ||
    typeof stages.nativeRuntimeCandidateName !== "string" ||
    !STAGE.test(stages.nativeRuntimeCandidateName) ||
    !stages.nativePairCandidateName.startsWith(
      "candidate-" + release.revision + "-",
    ) ||
    !stages.nativeRuntimeCandidateName.startsWith(
      "candidate-" + release.revision + "-",
    ) ||
    stages.nativePairCandidateName.toLowerCase() ===
      stages.nativeRuntimeCandidateName.toLowerCase()
  )
    reject();
  const identity = {
    sequence: release.sequence,
    revision: release.revision,
    nativePairManifestSha256: pairDigest,
  };
  const row = parseWindowsUpdateJournal({
    schema: 1,
    device: scope.device,
    project: scope.project,
    active: identity,
    highestAcceptedSequence: release.sequence,
    state: "READY",
    nativeBootstrap: {
      ...identity,
      archiveSha256: release.sha256,
      manifestSha256: release.manifestSha256,
      nativePairCandidateName: stages.nativePairCandidateName,
      nativeRuntimeCandidateName: stages.nativeRuntimeCandidateName,
      archiveBytes: release.bytes,
    },
  });
  const bytes = Buffer.from(JSON.stringify(row) + "\n", "utf8");
  return {
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    nativePairIdentity: row.nativeBootstrap,
    signatureVerified: false,
    nativeFileCustodyVerified: false,
    ownerTokenVerified: false,
    journalWritten: false,
    durable: false,
    activationAuthorized: false,
  };
}

// Bind three independent Elite-signed objects to one first-install
// identity. Never accepts a caller-selected trust root or signing key.
// This method performs no filesystem, SCM, owner-token or network operation.
export function prepareWindowsNativeFirstInstallJournal({
  scope,
  releaseEvidence,
  pairEvidence,
  ownerEvidence,
  stages,
  trustedPublicKeyPem,
  now,
}) {
  try {
    const signed = verifyReleaseManifest(
      releaseEvidence.rawManifest,
      releaseEvidence.detachedSignature,
      { "kmj-release-2026": trustedPublicKeyPem },
    );
    if (signed.bytes > MAX_ARCHIVE || signed.channel !== "stable") reject();
    verifyReleaseArchive(pairEvidence.artifacts.runtimeArchive, signed);
    const plan = {
      state: "NEW_SIGNED_RELEASE_CANDIDATE",
      sequence: signed.sequence,
      revision: signed.revision,
      archiveSha256: signed.sha256,
      archiveBytes: signed.bytes,
    };
    const pair = verifyWindowsNativeSignedPair(
      pairEvidence.rawManifest,
      pairEvidence.detachedSignature,
      trustedPublicKeyPem,
      plan,
    );
    verifyWindowsNativePairBytes(pair.manifest, pairEvidence.artifacts);
    const approved = verifyNativeOwnerGrant(
      ownerEvidence.rawGrant,
      ownerEvidence.detachedSignature,
      trustedPublicKeyPem,
      ownerEvidence.expected,
      now,
    );
    if (
      approved.grant.device !== scope.device ||
      approved.grant.project !== scope.project ||
      approved.grant.sequence !== signed.sequence ||
      approved.grant.revision !== signed.revision
    )
      reject();
    const proposal = planWindowsNativeFirstInstallRow(
      scope,
      {
        sequence: signed.sequence,
        revision: signed.revision,
        sha256: signed.sha256,
        bytes: signed.bytes,
        manifestSha256: createHash("sha256")
          .update(releaseEvidence.rawManifest)
          .digest("hex"),
      },
      pair.manifestSha256,
      stages,
    );
    return {
      ...proposal,
      signatureVerified: true,
      signedRuntimeBytesVerified: true,
      signedNativePairBytesVerified: true,
      signedOwnerGrantVerified: true,
      // Only native installed process/ACL/lock/SCM health can lift these.
      nativeFileCustodyVerified: false,
      ownerTokenVerified: false,
      journalWritten: false,
      durable: false,
      activationAuthorized: false,
    };
  } catch {
    reject();
  }
}
