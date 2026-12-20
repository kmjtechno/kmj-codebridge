import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { verifyRetainedNativeFirstInstallEvidence } from "./windows-native-first-install-offline-stage.js";
import { verifyWindowsNativeActivationGrant } from "./windows-native-activation-grant.js";
import { readWindowsUpdateJournalFile } from "./windows-update-journal-storage.js";
import { observeRetainedWindowsNativePair } from "./windows-native-pair-stage.js";
import { verifyDormantInstalledPairBytes } from "./windows-dormant-installed-binaries.js";
import { inspectWindowsNativeWorkspace } from "./windows-native-journal-flush.js";
import {
  assertWindowsUpdateLockHeld,
  withWindowsUpdateLock,
} from "./windows-update-lock.js";

function reject() {
  throw new Error("WINDOWS_NATIVE_ACTIVATION_PACKAGE_UNVERIFIED");
}

export function verifyNativeFirstActivationIdentity(
  snapshot,
  original,
  ownerSid,
) {
  const row = snapshot?.row;
  const initial = row?.nativeBootstrap;
  if (
    snapshot?.records !== 1 ||
    row?.state !== "READY" ||
    !initial ||
    !/^[a-f0-9]{64}$/.test(snapshot?.sha256 ?? "") ||
    typeof ownerSid !== "string" ||
    ownerSid.length < 15 ||
    original?.plan?.sequence !== initial.sequence ||
    original?.plan?.revision !== initial.revision ||
    original?.pairDigest !== initial.nativePairManifestSha256 ||
    row.highestAcceptedSequence !== initial.sequence ||
    row.active?.sequence !== initial.sequence ||
    row.active?.revision !== initial.revision ||
    row.active?.nativePairManifestSha256 !== initial.nativePairManifestSha256 ||
    row.device !== original?.device ||
    row.project !== original?.project
  )
    reject();
  return {
    sequence: initial.sequence,
    revision: initial.revision,
    nativePairManifestSha256: initial.nativePairManifestSha256,
    journalSha256: snapshot.sha256,
    device: row.device,
    project: row.project,
    ownerSid,
  };
}

function readFixedFile(root, basename, maxBytes) {
  const location = path.join(
    root,
    "downloads",
    "native-service-activation",
    basename,
  );
  const parent = path.dirname(location);
  for (const p of [path.join(root, "downloads"), parent]) {
    const st = fs.lstatSync(p);
    if (
      !st.isDirectory() ||
      st.isSymbolicLink() ||
      fs.realpathSync.native(p).toLowerCase() !== p.toLowerCase()
    )
      reject();
  }
  const before = fs.lstatSync(location, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    before.size < 1n ||
    before.size > BigInt(maxBytes)
  )
    reject();
  const fd = fs.openSync(location, "r");
  try {
    const unchanged = () => {
      const actual = fs.fstatSync(fd, { bigint: true });
      const named = fs.lstatSync(location, { bigint: true });
      return (
        actual.isFile() &&
        named.isFile() &&
        actual.nlink === 1n &&
        named.nlink === 1n &&
        actual.dev === before.dev &&
        actual.ino === before.ino &&
        named.dev === before.dev &&
        named.ino === before.ino &&
        actual.size === before.size &&
        named.size === before.size &&
        actual.mtimeNs === before.mtimeNs &&
        named.mtimeNs === before.mtimeNs &&
        actual.ctimeNs === before.ctimeNs &&
        named.ctimeNs === before.ctimeNs
      );
    };
    if (!unchanged()) reject();
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const got = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (got <= 0) reject();
      offset += got;
    }
    if (!unchanged()) reject();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

// Retained sequence-61 packaging proof only. The verified installer must
// still be admitted by the OWNER'S interactive elevated OS token and by a
// separately reviewed fixed MSI database table audit. No service start,
// DACL change, auto-start, update, rollback or journal writes happen here.
export async function inspectWindowsNativeFirstActivation(
  privateRoot,
  firstInstallBundle,
  now,
) {
  if (
    process.platform !== "win32" ||
    process.arch !== "x64" ||
    process.versions.node.split(".")[0] !== "24"
  )
    reject();
  inspectWindowsNativeWorkspace(privateRoot);
  const originalVerification = verifyRetainedNativeFirstInstallEvidence(
    firstInstallBundle,
    now,
  );
  const original = {
    ...originalVerification,
    device: firstInstallBundle.scope.device,
    project: firstInstallBundle.scope.project,
  };
  const ownerSid = firstInstallBundle.ownerEvidence.expected.ownerSid;
  return withWindowsUpdateLock(privateRoot, async (capability) => {
    assertWindowsUpdateLockHeld(privateRoot, capability);
    const before = readWindowsUpdateJournalFile(privateRoot);
    const identity = verifyNativeFirstActivationIdentity(
      before,
      original,
      ownerSid,
    );
    const retained = observeRetainedWindowsNativePair(
      privateRoot,
      capability,
      before.row.nativeBootstrap,
      firstInstallBundle.trustedPublicKeyPem,
    );
    const nativeFiles = verifyDormantInstalledPairBytes(
      privateRoot,
      retained.artifacts,
    );
    if (nativeFiles.installedNativePairBytesVerified !== true) reject();
    const msi = readFixedFile(privateRoot, "first-start.msi", 32 * 1024 * 1024);
    const raw = readFixedFile(privateRoot, "activation-grant.json", 4096);
    const signature = readFixedFile(
      privateRoot,
      "activation-grant.sig",
      128,
    ).toString("ascii");
    const verified = verifyWindowsNativeActivationGrant(
      raw,
      signature,
      firstInstallBundle.trustedPublicKeyPem,
      {
        ...identity,
        msiSha256: createHash("sha256").update(msi).digest("hex"),
        msiBytes: msi.length,
      },
      now,
    );
    assertWindowsUpdateLockHeld(privateRoot, capability);
    const after = readWindowsUpdateJournalFile(privateRoot);
    if (after.sha256 !== before.sha256 || after.records !== before.records)
      reject();
    return {
      ...identity,
      eliteSignatureVerified: verified.eliteSignatureVerified,
      exactMsiBytesVerified: true,
      signedNativeImagesVerified: true,
      historicalEnrollmentVerified: true,
      ownerTokenVerified: false,
      signedInstallerDatabaseVerified: false,
      installerExecuted: false,
      activationAuthorized: false,
      agentHealthVerified: false,
      rollbackVerified: false,
    };
  });
}
