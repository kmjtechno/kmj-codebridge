import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { verifyReleaseManifest } from "./update.js";
import { verifyRetainedWindowsRuntime } from "./windows-signed-feed.js";
import {
  verifyWindowsNativeSignedPair,
  verifyWindowsNativePairBytes,
} from "./windows-native-signed-pair.js";
import {
  parseNativeOwnerGrant,
  verifyNativeOwnerGrant,
} from "./windows-native-owner-grant.js";
import { prepareWindowsNativeFirstInstallJournal } from "./windows-native-first-install.js";
import { stageWindowsNativePairUnderLock } from "./windows-native-pair-stage.js";
import { materializeWindowsRuntimeArchive } from "./windows-runtime-materialize.js";
import { checkWindowsSignedSourceSyntax } from "./windows-source-syntax.js";
import { verifyWindowsOfflineCache } from "./windows-offline-cache.js";
import { installWindowsOfflineDependencies } from "./windows-offline-dependencies.js";
import { verifyWindowsInstalledRuntimeImports } from "./windows-runtime-import-preflight.js";
import {
  inspectWindowsNativeWorkspace,
  inspectWindowsNativeCandidate,
} from "./windows-native-journal-flush.js";
import {
  assertWindowsUpdateLockHeld,
  withWindowsUpdateLock,
} from "./windows-update-lock.js";

function reject() {
  throw new Error("WINDOWS_NATIVE_FIRST_STAGE_UNVERIFIED");
}

// Do not fabricate an accepted release or fetch a mutable latest feed
// during bootstrap. The exact offline package and owner grant must agree.
export function verifyOfflineNativeFirstStageEvidence(input, now) {
  try {
    const {
      scope,
      releaseEvidence,
      pairEvidence,
      ownerEvidence,
      trustedPublicKeyPem,
    } = input;
    const release = verifyReleaseManifest(
      releaseEvidence.rawManifest,
      releaseEvidence.detachedSignature,
      { "kmj-release-2026": trustedPublicKeyPem },
    );
    const plan = {
      state: "NEW_SIGNED_RELEASE_CANDIDATE",
      sequence: release.sequence,
      revision: release.revision,
      archiveSha256: release.sha256,
      archiveBytes: release.bytes,
      manifestSha256: createHash("sha256")
        .update(releaseEvidence.rawManifest)
        .digest("hex"),
    };
    verifyRetainedWindowsRuntime(
      releaseEvidence,
      pairEvidence.artifacts.runtimeArchive,
      plan,
      trustedPublicKeyPem,
    );
    const pair = verifyWindowsNativeSignedPair(
      pairEvidence.rawManifest,
      pairEvidence.detachedSignature,
      trustedPublicKeyPem,
      plan,
    );
    verifyWindowsNativePairBytes(pair.manifest, pairEvidence.artifacts);
    const { grant } = verifyNativeOwnerGrant(
      ownerEvidence.rawGrant,
      ownerEvidence.detachedSignature,
      trustedPublicKeyPem,
      ownerEvidence.expected,
      now,
    );
    if (
      grant.device !== scope.device ||
      grant.project !== scope.project ||
      grant.sequence !== release.sequence ||
      grant.revision !== release.revision
    )
      reject();
    return { release, plan, pairDigest: pair.manifestSha256 };
  } catch {
    reject();
  }
}

// Historical verification is NOT a new enrollment or renewed owner grant.
// Once the native installer has accepted an immutable genesis and installed
// the dormant SCM service, the retained signed artifacts may be verified
// after the grant's expiry. A reviewer must still bind them to the protected
// exact genesis under lock. Only the original install path above is allowed
// to enforce the grant's *current* time window as a fresh authorization.
export function verifyRetainedNativeFirstInstallEvidence(input, now) {
  try {
    const grant = parseNativeOwnerGrant(input?.ownerEvidence?.rawGrant);
    if (
      !Number.isSafeInteger(now) ||
      now < grant.issuedAt ||
      grant.issuedAt >= grant.expiresAt
    )
      reject();
    const verified = verifyOfflineNativeFirstStageEvidence(
      input,
      grant.issuedAt,
    );
    return {
      ...verified,
      historicalOwnerGrantSignatureVerified: true,
      newOwnerEnrollmentAuthorized: false,
      activationAuthorized: false,
    };
  } catch {
    reject();
  }
}

function requireNoJournal(privateRoot) {
  try {
    fs.lstatSync(path.join(privateRoot, "update-journal.jsonl"));
  } catch (error) {
    if (error?.code === "ENOENT") return;
    reject();
  }
  reject();
}

// Local trusted owner adapter only. The installed host must independently
// admit Node/npm and the interactive owner token. The native CLI still owns
// journal genesis, SCM registration, and live process admission.
export async function stageOfflineNativeFirstInstall(privateRoot, input) {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    Number(process.versions.node.split(".")[0]) !== 24
  )
    reject();
  const now = () => Math.floor(Date.now() / 1000);
  const verified = verifyOfflineNativeFirstStageEvidence(input, now());
  inspectWindowsNativeWorkspace(privateRoot);
  requireNoJournal(privateRoot);
  return withWindowsUpdateLock(privateRoot, async (capability) => {
    const unchanged = () => {
      assertWindowsUpdateLockHeld(privateRoot, capability);
      requireNoJournal(privateRoot);
      inspectWindowsNativeWorkspace(privateRoot);
    };
    unchanged();
    const { release, plan } = verified;
    const archive = input.pairEvidence.artifacts.runtimeArchive;
    checkWindowsSignedSourceSyntax(archive, release);
    verifyWindowsOfflineCache(archive, release, privateRoot);
    const staged = materializeWindowsRuntimeArchive(
      archive,
      release,
      path.join(privateRoot, "stages"),
    );
    const runtimeName = path.basename(staged.stage);
    inspectWindowsNativeCandidate(privateRoot, runtimeName);
    installWindowsOfflineDependencies(
      archive,
      release,
      privateRoot,
      runtimeName,
    );
    inspectWindowsNativeCandidate(privateRoot, runtimeName);
    const imports = verifyWindowsInstalledRuntimeImports(
      archive,
      release,
      privateRoot,
      runtimeName,
    );
    if (
      imports.revision !== plan.revision ||
      imports.sequence !== plan.sequence ||
      imports.postInstallSourceVerified !== true ||
      imports.dependencyInventoryVerified !== true ||
      imports.dependencyContentVerified !== true ||
      imports.runtimeImportsVerified !== true
    )
      reject();
    unchanged();
    const pair = stageWindowsNativePairUnderLock(
      privateRoot,
      capability,
      plan,
      {
        ...input.pairEvidence,
        runtimeEvidence: input.releaseEvidence,
      },
      input.trustedPublicKeyPem,
    );
    unchanged();
    const proposal = prepareWindowsNativeFirstInstallJournal({
      ...input,
      now: now(),
      stages: {
        nativePairCandidateName: pair.nativePairCandidateName,
        nativeRuntimeCandidateName: runtimeName,
      },
    });
    if (
      proposal.nativePairIdentity.nativePairManifestSha256 !==
      verified.pairDigest
    )
      reject();
    inspectWindowsNativeCandidate(privateRoot, runtimeName);
    inspectWindowsNativeCandidate(privateRoot, pair.nativePairCandidateName);
    unchanged();
    return {
      ...proposal,
      runtimeImportsVerified: true,
      stageAclSnapshotVerified: true,
      activationAttempted: false,
      scmRegistrationVerified: false,
      agentHealthVerified: false,
    };
  });
}
