import fs from "node:fs";
import path from "node:path";
import { verifyRetainedNativeFirstInstallEvidence } from "./windows-native-first-install-offline-stage.js";
import { observeRetainedWindowsNativePair } from "./windows-native-pair-stage.js";
import { verifyWindowsInstalledRuntimeImports } from "./windows-runtime-import-preflight.js";
import { verifyWindowsInstalledDependencyContent } from "./windows-dependency-content.js";
import { verifyWindowsFinalizedSource } from "./windows-runtime-materialize.js";
import { verifyDormantInstalledPairBytes } from "./windows-dormant-installed-binaries.js";
import { windowsReleaseMarkerBytes } from "./windows-reserved-release-marker.js";
import {
  inspectWindowsNativeCandidate,
  inspectWindowsNativeWorkspace,
} from "./windows-native-journal-flush.js";
import { readWindowsUpdateJournalFile } from "./windows-update-journal-storage.js";
import {
  assertWindowsUpdateLockHeld,
  withWindowsUpdateLock,
} from "./windows-update-lock.js";

function reject() {
  throw new Error("WINDOWS_DORMANT_RUNTIME_FINALIZATION_UNVERIFIED");
}

// The genesis row is an installed dormant identity, not live health.
// A pending, rolled-back or subsequently updated journal is not eligible.
export function admitDormantRuntimeIdentity(
  snapshot,
  expectedSha,
  input,
  evidence,
) {
  const row = snapshot?.row;
  const identity = row?.nativeBootstrap;
  if (
    !/^[a-f0-9]{64}$/.test(expectedSha ?? "") ||
    snapshot?.sha256 !== expectedSha ||
    snapshot.records !== 1 ||
    row?.state !== "READY" ||
    !identity ||
    row.device !== input.scope.device ||
    row.project !== input.scope.project ||
    row.highestAcceptedSequence !== identity.sequence ||
    row.active.sequence !== identity.sequence ||
    row.active.revision !== identity.revision ||
    row.active.nativePairManifestSha256 !== identity.nativePairManifestSha256 ||
    identity.sequence !== evidence.plan.sequence ||
    identity.revision !== evidence.plan.revision ||
    identity.archiveSha256 !== evidence.plan.archiveSha256 ||
    identity.archiveBytes !== evidence.plan.archiveBytes ||
    identity.manifestSha256 !== evidence.plan.manifestSha256 ||
    identity.nativePairManifestSha256 !== evidence.pairDigest
  )
    reject();
  return identity;
}

// Only the trusted local activation coordinator may call this while holding
// its owner admission. This repairs the missing first-install runtime marker
// without creating or modifying a journal, reinstallation, service startup,
// or claiming that an owner grant alone authorizes process activation.
export async function finalizeWindowsDormantRuntime(
  privateRoot,
  input,
  expectedSha,
) {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    process.versions.node.split(".")[0] !== "24"
  )
    reject();
  const verify = () =>
    verifyRetainedNativeFirstInstallEvidence(
      input,
      Math.floor(Date.now() / 1000),
    );
  inspectWindowsNativeWorkspace(privateRoot);
  const initial = admitDormantRuntimeIdentity(
    readWindowsUpdateJournalFile(privateRoot),
    expectedSha,
    input,
    verify(),
  );
  return withWindowsUpdateLock(privateRoot, async (capability) => {
    const unchanged = () => {
      assertWindowsUpdateLockHeld(privateRoot, capability);
      const identity = admitDormantRuntimeIdentity(
        readWindowsUpdateJournalFile(privateRoot),
        expectedSha,
        input,
        verify(),
      );
      if (JSON.stringify(identity) !== JSON.stringify(initial)) reject();
      inspectWindowsNativeWorkspace(privateRoot);
    };
    unchanged();
    const retained = observeRetainedWindowsNativePair(
      privateRoot,
      capability,
      initial,
      input.trustedPublicKeyPem,
    );
    const installed = verifyDormantInstalledPairBytes(
      privateRoot,
      retained.artifacts,
    );
    if (installed.installedNativePairBytesVerified !== true) reject();
    const name = initial.nativeRuntimeCandidateName;
    const stage = path.join(privateRoot, "stages", name);
    const marker = path.join(stage, ".codebridge-release.json");
    const archive = retained.artifacts.runtimeArchive;
    const manifest = retained.runtimeManifest;
    const bytes = windowsReleaseMarkerBytes(initial);
    inspectWindowsNativeCandidate(privateRoot, name);
    let existing;
    try {
      existing = fs.lstatSync(marker, { bigint: true });
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (!existing) {
      const imports = verifyWindowsInstalledRuntimeImports(
        archive,
        manifest,
        privateRoot,
        name,
      );
      if (
        imports.runtimeImportsVerified !== true ||
        imports.dependencyContentVerified !== true ||
        imports.postInstallSourceVerified !== true
      )
        reject();
      unchanged();
      inspectWindowsNativeCandidate(privateRoot, name);
      const fd = fs.openSync(marker, "wx+", 0o600);
      try {
        const first = fs.fstatSync(fd, { bigint: true });
        if (!first.isFile() || first.nlink !== 1n || first.size !== 0n)
          reject();
        if (fs.writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length)
          reject();
        fs.fsyncSync(fd);
        const result = Buffer.alloc(bytes.length);
        if (
          fs.readSync(fd, result, 0, result.length, 0) !== result.length ||
          !result.equals(bytes)
        )
          reject();
        const after = fs.fstatSync(fd, { bigint: true });
        const named = fs.lstatSync(marker, { bigint: true });
        if (
          !named.isFile() ||
          after.nlink !== 1n ||
          named.nlink !== 1n ||
          first.dev !== after.dev ||
          first.ino !== after.ino ||
          named.dev !== after.dev ||
          named.ino !== after.ino ||
          after.size !== BigInt(bytes.length) ||
          named.size !== after.size ||
          named.mtimeNs !== after.mtimeNs
        )
          reject();
      } finally {
        fs.closeSync(fd);
      }
    }
    // Existing markers are never overwritten; exact signed tree and marker
    // contents must pass the same verifier even on an idempotent resume.
    const source = verifyWindowsFinalizedSource(
      archive,
      manifest,
      stage,
      initial,
    );
    const dependencies = verifyWindowsInstalledDependencyContent(
      archive,
      manifest,
      privateRoot,
      name,
    );
    if (
      source.finalizedMarkerVerified !== true ||
      dependencies.dependencyContentVerified !== true ||
      dependencies.dependencyInventoryVerified !== true
    )
      reject();
    inspectWindowsNativeCandidate(privateRoot, name);
    unchanged();
    return {
      sequence: initial.sequence,
      revision: initial.revision,
      journalSha256: expectedSha,
      finalizedMarkerVerified: true,
      dependencyContentVerified: true,
      installedNativePairBytesVerified: true,
      installedNativePairAclVerified: false,
      existingMarkerReused: Boolean(existing),
      activationAuthorized: false,
      activationAttempted: false,
      agentHealthVerified: false,
    };
  });
}
