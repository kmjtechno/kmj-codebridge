import fs from "node:fs";
import path from "node:path";
import {
  verifyWindowsNativeSignedPair,
  verifyWindowsNativePairBytes,
} from "./windows-native-signed-pair.js";
import { verifyRetainedWindowsRuntime } from "./windows-signed-feed.js";
import { verifyWindowsFinalizedSource } from "./windows-runtime-materialize.js";
import { verifyWindowsInstalledDependencyContent } from "./windows-dependency-content.js";
import { assertWindowsUpdateLockHeld } from "./windows-update-lock.js";
import { readWindowsNativeRetainedIdentities } from "./windows-update-journal-storage.js";
import {
  inspectWindowsNativeWorkspace,
  inspectWindowsNativeCandidate,
} from "./windows-native-journal-flush.js";

const FILES = Object.freeze({
  runtimeArchive: "runtime-archive.bin",
  supervisorExe: "kmj-supervisor-v2.exe",
  ownerControlExe: "kmj-supervisorctl.exe",
});

// Validate the machine type and executable header before writing signed
// native files. This is not a substitute for signature, imports or health.
export function assertWindowsX64Executable(bytes) {
  const reject = () => {
    throw new Error("WINDOWS_NATIVE_PAIR_PE_UNVERIFIED");
  };
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 128 ||
    bytes.readUInt16LE(0) !== 0x5a4d
  )
    reject();
  const offset = bytes.readUInt32LE(0x3c);
  if (offset < 64 || offset > bytes.length - 26) reject();
  const optionalSize = bytes.readUInt16LE(offset + 20);
  const characteristics = bytes.readUInt16LE(offset + 22);
  if (
    bytes.readUInt32LE(offset) !== 0x4550 ||
    bytes.readUInt16LE(offset + 4) !== 0x8664 ||
    bytes.readUInt16LE(offset + 6) === 0 ||
    optionalSize < 112 ||
    optionalSize > bytes.length - offset - 24 ||
    bytes.readUInt16LE(offset + 24) !== 0x20b ||
    !(characteristics & 0x0002) ||
    characteristics & 0x2000
  )
    reject();
}

function readBounded(file, maxBytes) {
  const before = fs.lstatSync(file, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    before.size < 1n ||
    before.size > BigInt(maxBytes)
  )
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_FILE_UNTRUSTED");
  const fd = fs.openSync(file, "r");
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino)
      throw new Error("WINDOWS_NATIVE_PAIR_STAGE_FILE_CHANGED");
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = fs.readSync(
        fd,
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (count <= 0) throw new Error("WINDOWS_NATIVE_PAIR_STAGE_FILE_CHANGED");
      offset += count;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    const atPath = fs.lstatSync(file, { bigint: true });
    if (
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.nlink !== 1n ||
      atPath.dev !== after.dev ||
      atPath.ino !== after.ino ||
      atPath.nlink !== 1n ||
      atPath.size !== after.size ||
      atPath.mtimeNs !== after.mtimeNs
    )
      throw new Error("WINDOWS_NATIVE_PAIR_STAGE_FILE_CHANGED");
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function readExact(file, expected) {
  const bytes = readBounded(file, expected.length);
  if (!bytes.equals(expected))
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_FILE_CHANGED");
  return bytes;
}

function writeExact(file, bytes) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Trusted local owner adapter only, under the existing journal transaction
// lock. The root and candidate DACL are checked through the native helper.
// Never register an SCM service or run an EXE from this staging function.
export function stageWindowsNativePairUnderLock(
  privateRoot,
  capability,
  plan,
  pair,
  trustedPublicKeyPem,
) {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("WINDOWS_NATIVE_PAIR_PLATFORM_REQUIRED");
  assertWindowsUpdateLockHeld(privateRoot, capability);
  inspectWindowsNativeWorkspace(privateRoot);
  const verified = verifyWindowsNativeSignedPair(
    pair?.rawManifest,
    pair?.detachedSignature,
    trustedPublicKeyPem,
    plan,
  );
  verifyWindowsNativePairBytes(verified.manifest, pair.artifacts);
  verifyRetainedWindowsRuntime(
    pair.runtimeEvidence,
    pair.artifacts.runtimeArchive,
    plan,
    trustedPublicKeyPem,
  );
  assertWindowsX64Executable(pair.artifacts.supervisorExe);
  assertWindowsX64Executable(pair.artifacts.ownerControlExe);
  const stages = path.join(privateRoot, "stages");
  const candidate = fs.mkdtempSync(
    path.join(stages, "candidate-" + plan.revision + "-"),
  );
  const candidateName = path.basename(candidate);
  // The directory inherits the protected parent ACL at creation. Inspect
  // before writing, again after writes, and after exact content readback.
  inspectWindowsNativeCandidate(privateRoot, candidateName);
  const entries = [
    ["native-pair.json", pair.rawManifest],
    ["native-pair.sig", Buffer.from(pair.detachedSignature, "ascii")],
    ["release-manifest.json", pair.runtimeEvidence.rawManifest],
    [
      "release-manifest.sig",
      Buffer.from(pair.runtimeEvidence.detachedSignature, "ascii"),
    ],
    ...Object.entries(FILES).map(([key, name]) => [name, pair.artifacts[key]]),
  ];
  for (const [name, bytes] of entries) {
    assertWindowsUpdateLockHeld(privateRoot, capability);
    writeExact(path.join(candidate, name), bytes);
  }
  const inspected = inspectWindowsNativeCandidate(privateRoot, candidateName);
  const actual = fs.readdirSync(candidate).sort();
  const expected = entries.map(([name]) => name).sort();
  if (
    inspected.stageObjects !== entries.length + 1 ||
    actual.length !== expected.length ||
    actual.some((name, index) => name !== expected[index])
  )
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_INVENTORY_UNVERIFIED");
  const readback = new Map(
    entries.map(([name, bytes]) => [
      name,
      readExact(path.join(candidate, name), bytes),
    ]),
  );
  const readManifest = verifyWindowsNativeSignedPair(
    readback.get("native-pair.json"),
    readback.get("native-pair.sig").toString("ascii"),
    trustedPublicKeyPem,
    plan,
  );
  verifyWindowsNativePairBytes(
    readManifest.manifest,
    Object.fromEntries(
      Object.entries(FILES).map(([key, name]) => [key, readback.get(name)]),
    ),
  );
  verifyRetainedWindowsRuntime(
    {
      rawManifest: readback.get("release-manifest.json"),
      detachedSignature: readback.get("release-manifest.sig").toString("ascii"),
    },
    readback.get("runtime-archive.bin"),
    plan,
    trustedPublicKeyPem,
  );
  inspectWindowsNativeCandidate(privateRoot, candidateName);
  assertWindowsUpdateLockHeld(privateRoot, capability);
  return {
    retainedRuntimeEvidenceVerified: true,
    nativePairCandidateName: candidateName,
    nativePairManifestSha256: readManifest.manifestSha256,
    nativePairBytesVerified: true,
    nativePairAclSnapshotVerified: true,
    nativePairActivationAttempted: false,
    nativePairHealthVerified: false,
  };
}

// The caller independently obtains the exact accepted historical identity
// from the protected journal. The slot is derived from that identity;
// neither a feed nor a directory listing selects a rollback target.
// This read-only observation cannot authorize a launch or journal mutation.
export function observeRetainedWindowsNativePair(
  privateRoot,
  capability,
  identity,
  trustedPublicKeyPem,
) {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("WINDOWS_NATIVE_PAIR_PLATFORM_REQUIRED");
  assertWindowsUpdateLockHeld(privateRoot, capability);
  inspectWindowsNativeWorkspace(privateRoot);
  const snapshot = readWindowsNativeRetainedIdentities(privateRoot);
  const fields = [
    "sequence",
    "revision",
    "archiveSha256",
    "archiveBytes",
    "manifestSha256",
    "nativePairManifestSha256",
    "nativePairCandidateName",
    "nativeRuntimeCandidateName",
  ];
  if (
    !identity ||
    ![snapshot.active, snapshot.pending].some(
      (row) => row && fields.every((key) => row[key] === identity[key]),
    )
  )
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_IDENTITY_UNVERIFIED");
  const name = identity.nativePairCandidateName;
  if (
    typeof name !== "string" ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(name) ||
    !name.startsWith("candidate-" + identity.revision + "-") ||
    !/^[a-f0-9]{64}$/.test(identity.nativePairManifestSha256 ?? "")
  )
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_IDENTITY_UNVERIFIED");
  inspectWindowsNativeCandidate(privateRoot, name);
  const slot = path.join(privateRoot, "stages", name);
  const read = (file, max) => readBounded(path.join(slot, file), max);
  const artifacts = {
    runtimeArchive: read("runtime-archive.bin", 64 * 1024 * 1024),
    supervisorExe: read("kmj-supervisor-v2.exe", 1024 * 1024),
    ownerControlExe: read("kmj-supervisorctl.exe", 1024 * 1024),
  };
  const verified = verifyWindowsNativeSignedPair(
    read("native-pair.json", 16384),
    read("native-pair.sig", 86).toString("ascii"),
    trustedPublicKeyPem,
    { ...identity, state: "NEW_SIGNED_RELEASE_CANDIDATE" },
  );
  if (verified.manifestSha256 !== identity.nativePairManifestSha256)
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_IDENTITY_UNVERIFIED");
  verifyWindowsNativePairBytes(verified.manifest, artifacts);
  const runtimeManifest = verifyRetainedWindowsRuntime(
    {
      rawManifest: read("release-manifest.json", 65536),
      detachedSignature: read("release-manifest.sig", 86).toString("ascii"),
    },
    artifacts.runtimeArchive,
    identity,
    trustedPublicKeyPem,
  );
  inspectWindowsNativeCandidate(privateRoot, name);
  assertWindowsUpdateLockHeld(privateRoot, capability);
  if (
    readWindowsNativeRetainedIdentities(privateRoot).sha256 !== snapshot.sha256
  )
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_IDENTITY_UNVERIFIED");
  return {
    runtimeManifest,
    pairManifest: verified.manifest,
    artifacts,
    retainedRuntimeEvidenceVerified: true,
    activationAttempted: false,
    rollbackAuthorized: false,
  };
}

/** Read-only verified finalized runtime and native pair under one lock.
 * No runtime start, process identity, Node trust or activation is inferred.
 */
export function observeRetainedWindowsFinalizedRuntime(
  privateRoot,
  capability,
  identity,
  trustedPublicKeyPem,
) {
  assertWindowsUpdateLockHeld(privateRoot, capability);
  inspectWindowsNativeWorkspace(privateRoot);
  const snapshot = readWindowsNativeRetainedIdentities(privateRoot);
  const retained = observeRetainedWindowsNativePair(
    privateRoot,
    capability,
    identity,
    trustedPublicKeyPem,
  );
  const name = identity.nativeRuntimeCandidateName;
  const stage = path.join(privateRoot, "stages", name);
  inspectWindowsNativeCandidate(privateRoot, name);
  const content = verifyWindowsInstalledDependencyContent(
    retained.artifacts.runtimeArchive,
    retained.runtimeManifest,
    privateRoot,
    name,
  );
  const source = verifyWindowsFinalizedSource(
    retained.artifacts.runtimeArchive,
    retained.runtimeManifest,
    stage,
    identity,
  );
  inspectWindowsNativeCandidate(privateRoot, name);
  assertWindowsUpdateLockHeld(privateRoot, capability);
  if (
    readWindowsNativeRetainedIdentities(privateRoot).sha256 !== snapshot.sha256
  )
    throw new Error("WINDOWS_NATIVE_PAIR_STAGE_IDENTITY_UNVERIFIED");
  return {
    ...source,
    ...content,
    retainedRuntimeEvidenceVerified: true,
    finalizedMarkerVerified: true,
    dependencyContentVerified: true,
    dependencyInventoryVerified: true,
    protectedStageVerified: true,
    runtimePreflightVerified: false,
    activationAttempted: false,
    rollbackAuthorized: false,
  };
}
