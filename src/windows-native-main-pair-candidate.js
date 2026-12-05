import { createHash } from "node:crypto";
import { assertWindowsX64Executable } from "./windows-native-pair-stage.js";
import { parseWindowsNativePairManifest } from "./windows-native-signed-pair.js";

const SHA = /^[a-f0-9]{40}$/;
const ID = /^[1-9][0-9]{0,19}$/;
const FILES = {
  supervisorExe: "kmj-supervisor-v2.exe",
  ownerControlExe: "kmj-supervisorctl.exe",
};

function reject() {
  throw new Error("WINDOWS_NATIVE_MAIN_CANDIDATE_UNVERIFIED");
}

function component(bytes, limit) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > limit)
    reject();
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
}

// Pure canonical bytes preparation. The expected run identity must come
// from independent protected-main CI verification. The unsigned receipt
// and matching hashes alone never prove that CI ran or that signing,
// publishing, installation or activation is authorized.
export function prepareNativeMainPairManifest({
  receipt,
  expectedRevision,
  expectedRunId,
  expectedRunAttempt,
  runtimePlan,
  artifacts,
}) {
  if (
    typeof expectedRevision !== "string" ||
    !SHA.test(expectedRevision) ||
    typeof expectedRunId !== "string" ||
    !ID.test(expectedRunId) ||
    typeof expectedRunAttempt !== "string" ||
    !ID.test(expectedRunAttempt) ||
    receipt?.schema !== "kmj-native-v2-main-candidate-v1" ||
    receipt.repository !== "kmjtechno/kmj-codebridge" ||
    receipt.sourceRef !== "refs/heads/main" ||
    receipt.checkoutSha !== expectedRevision ||
    receipt.runId !== expectedRunId ||
    receipt.runAttempt !== expectedRunAttempt ||
    receipt.platform !== "win32-x64" ||
    receipt.signed !== false ||
    receipt.ownerApproved !== false ||
    receipt.eligibleForSigning !== false ||
    receipt.installationAuthorized !== false ||
    receipt.activationVerified !== false ||
    !Array.isArray(receipt.components) ||
    receipt.components.length !== 2 ||
    runtimePlan?.state !== "NEW_SIGNED_RELEASE_CANDIDATE" ||
    runtimePlan.revision !== expectedRevision
  )
    reject();

  const components = {
    runtimeArchive: component(artifacts?.runtimeArchive, 64 * 1024 * 1024),
    supervisorExe: component(artifacts?.supervisorExe, 1024 * 1024),
    ownerControlExe: component(artifacts?.ownerControlExe, 1024 * 1024),
  };
  for (const [role, filename] of Object.entries(FILES)) {
    const entries = receipt.components.filter(
      (entry) => entry?.name === filename,
    );
    if (
      entries.length !== 1 ||
      entries[0].sha256 !== components[role].sha256 ||
      entries[0].bytes !== components[role].bytes
    )
      reject();
    assertWindowsX64Executable(artifacts[role]);
  }
  if (
    new Set(Object.values(components).map((entry) => entry.sha256)).size !== 3
  )
    reject();
  // Field order matches the strict C++ parser, not arbitrary JSON ordering.
  const raw = Buffer.from(
    JSON.stringify({
      schema: 1,
      keyId: "kmj-release-2026",
      platform: "win32-x64",
      sequence: runtimePlan.sequence,
      revision: expectedRevision,
      components,
    }),
    "utf8",
  );
  parseWindowsNativePairManifest(raw, runtimePlan);
  return {
    raw,
    manifestSha256: createHash("sha256").update(raw).digest("hex"),
    candidateBytesMatched: true,
    independentCiVerified: false,
    signingAuthorized: false,
    installationAuthorized: false,
    activationVerified: false,
  };
}
