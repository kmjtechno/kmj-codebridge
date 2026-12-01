import { createHash } from "node:crypto";
import {
  parseWindowsNativePairManifest,
  verifyWindowsNativePairBytes,
  verifyWindowsNativeSignedPair,
} from "./windows-native-signed-pair.js";
import { assertWindowsX64Executable } from "./windows-native-pair-stage.js";

const COMPONENTS = ["runtimeArchive", "supervisorExe", "ownerControlExe"];
const MAX_NATIVE_BYTES = 1024 * 1024;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

function reject() {
  throw new Error("WINDOWS_NATIVE_PAIR_PUBLICATION_UNVERIFIED");
}

function inspectArtifacts(artifacts) {
  if (
    !artifacts ||
    Object.keys(artifacts).length !== COMPONENTS.length ||
    !COMPONENTS.every((key) => Object.hasOwn(artifacts, key))
  )
    reject();
  const components = {};
  for (const key of COMPONENTS) {
    const bytes = artifacts[key];
    const limit =
      key === "runtimeArchive" ? MAX_ARCHIVE_BYTES : MAX_NATIVE_BYTES;
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > limit)
      reject();
    if (key !== "runtimeArchive") assertWindowsX64Executable(bytes);
    components[key] = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    };
  }
  // Distinct roles must not accidentally contain the same executable.
  if (components.supervisorExe.sha256 === components.ownerControlExe.sha256)
    reject();
  return components;
}

// Pure preparation for the existing Elite-only release authority. The
// caller must independently admit the exact-head CI build artifacts and
// the verified runtime release plan. No signing key, file IO, network,
// publisher mutation or authorization is provided by this function.
export function prepareWindowsNativePairManifestForSigning(plan, artifacts) {
  const components = inspectArtifacts(artifacts);
  const manifest = {
    schema: 1,
    keyId: "kmj-release-2026",
    platform: "win32-x64",
    sequence: plan?.sequence,
    revision: plan?.revision,
    components,
  };
  const rawManifest = Buffer.from(JSON.stringify(manifest), "utf8");
  const parsed = parseWindowsNativePairManifest(rawManifest, plan);
  verifyWindowsNativePairBytes(parsed, artifacts);
  return {
    rawManifest,
    manifestSha256: createHash("sha256").update(rawManifest).digest("hex"),
    componentBytesVerified: true,
    eliteSignatureVerified: false,
    publicationAuthorized: false,
    activationAttempted: false,
  };
}

// Publisher must run this on the final immutable bytes before exposing
// any native pair. It uses the same pinned Elite public key and signed
// runtime identity as the device. This is not CI, publisher authorization,
// a durable publication receipt or permission to advance stable/latest.
export function verifyWindowsNativePairPublicationCandidate(
  plan,
  artifacts,
  rawManifest,
  signature,
  trustedPublicKeyPem,
) {
  const prepared = prepareWindowsNativePairManifestForSigning(plan, artifacts);
  if (
    !Buffer.isBuffer(rawManifest) ||
    !prepared.rawManifest.equals(rawManifest)
  )
    reject();
  const verified = verifyWindowsNativeSignedPair(
    rawManifest,
    signature,
    trustedPublicKeyPem,
    plan,
  );
  verifyWindowsNativePairBytes(verified.manifest, artifacts);
  return {
    sequence: verified.manifest.sequence,
    revision: verified.manifest.revision,
    manifestSha256: verified.manifestSha256,
    componentBytesVerified: true,
    eliteSignatureVerified: true,
    publicationAuthorized: false,
    publicationAttempted: false,
    activationAttempted: false,
  };
}
