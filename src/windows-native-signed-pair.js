import { createHash, createPublicKey, verify } from "node:crypto";

const OWNER_FINGERPRINT =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const COMPONENTS = ["runtimeArchive", "supervisorExe", "ownerControlExe"];

function reject() {
  throw new Error("WINDOWS_NATIVE_PAIR_UNVERIFIED");
}

function keys(value, expected) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((name) => Object.hasOwn(value, name))
  );
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// Pure artifact contract; callers cannot substitute an artifact from another
// sequence or revision. A signed pair is not installation or runtime health.
export function parseWindowsNativePairManifest(raw, runtimePlan) {
  if (!Buffer.isBuffer(raw) || raw.length < 1 || raw.length > 16384) reject();
  const text = raw.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(raw)) reject();
  let row;
  try {
    row = JSON.parse(text);
  } catch {
    reject();
  }
  if (
    JSON.stringify(row) !== text ||
    !keys(row, [
      "schema",
      "keyId",
      "platform",
      "sequence",
      "revision",
      "components",
    ]) ||
    row.schema !== 1 ||
    row.keyId !== "kmj-release-2026" ||
    row.platform !== "win32-x64" ||
    !Number.isSafeInteger(row.sequence) ||
    row.sequence < 1 ||
    typeof row.revision !== "string" ||
    !SHA.test(row.revision) ||
    !keys(row.components, COMPONENTS) ||
    runtimePlan?.state !== "NEW_SIGNED_RELEASE_CANDIDATE" ||
    row.sequence !== runtimePlan.sequence ||
    row.revision !== runtimePlan.revision
  )
    reject();
  for (const name of COMPONENTS) {
    const component = row.components[name];
    if (
      !keys(component, ["sha256", "bytes"]) ||
      typeof component.sha256 !== "string" ||
      !HASH.test(component.sha256) ||
      !Number.isSafeInteger(component.bytes) ||
      component.bytes < 1 ||
      component.bytes > 64 * 1024 * 1024
    )
      reject();
  }
  if (
    row.components.runtimeArchive.sha256 !== runtimePlan.archiveSha256 ||
    row.components.runtimeArchive.bytes !== runtimePlan.archiveBytes
  )
    reject();
  return row;
}

// Pure cryptographic primitive; the production entrypoint below fixes the
// Elite trust anchor. Do not expose a key-selection or signing API.
export function verifyWindowsNativePairSignature(raw, signature, publicKey) {
  if (
    !Buffer.isBuffer(raw) ||
    raw.length < 1 ||
    raw.length > 16384 ||
    typeof signature !== "string" ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature)
  )
    reject();
  const bytes = Buffer.from(signature, "base64url");
  if (bytes.toString("base64url") !== signature) reject();
  try {
    if (
      publicKey.type !== "public" ||
      publicKey.asymmetricKeyType !== "ed25519" ||
      !verify(null, raw, publicKey, bytes)
    )
      reject();
  } catch {
    reject();
  }
}

export function verifyWindowsNativeSignedPair(
  raw,
  signature,
  pem,
  runtimePlan,
) {
  if (
    typeof pem !== "string" ||
    pem.length > 8192 ||
    !pem.startsWith("-----BEGIN PUBLIC KEY-----") ||
    pem.includes("PRIVATE KEY")
  )
    reject();
  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    reject();
  }
  if (
    key.asymmetricKeyType !== "ed25519" ||
    digest(key.export({ type: "spki", format: "der" })) !== OWNER_FINGERPRINT
  )
    reject();
  verifyWindowsNativePairSignature(raw, signature, key);
  const manifest = parseWindowsNativePairManifest(raw, runtimePlan);
  return {
    manifest,
    manifestSha256: digest(raw),
    eliteSignatureVerified: true,
    activationAttempted: false,
  };
}

// Recheck every signed component before the separately protected native
// install transaction. Buffers must be acquired under trusted file custody;
// this function performs no file access, process launch or privilege change.
export function verifyWindowsNativePairBytes(manifest, artifacts) {
  if (!keys(manifest?.components, COMPONENTS) || !keys(artifacts, COMPONENTS))
    reject();
  for (const name of COMPONENTS) {
    const entry = manifest.components[name];
    const bytes = artifacts[name];
    if (
      !Buffer.isBuffer(bytes) ||
      bytes.length !== entry.bytes ||
      digest(bytes) !== entry.sha256
    )
      reject();
  }
  return {
    componentBytesVerified: true,
    activationAttempted: false,
    runtimeHealthVerified: false,
  };
}
