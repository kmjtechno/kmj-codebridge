import { createHash, createPublicKey } from "node:crypto";
import { verifyWindowsNativePairSignature } from "./windows-native-signed-pair.js";

// Exact existing Elite Ed25519 release authority, never a caller-provided
// signer. The machine-local installer must validate the owner token and
// protected on-disk MSI, journal and signed images independently.
const ELITE_KEY_FINGERPRINT =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const ZERO_SHA256 = "0".repeat(64);
const MAX_NATIVE_TIMESTAMP = 253402300799;
const OWNER =
  /^S-1-(?:5-21|12-1)-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})-(?:0|[1-9][0-9]{0,9})$/;
function canonicalOwnerSid(value) {
  if (typeof value !== "string" || value.length > 184 || !OWNER.test(value))
    return false;
  return value
    .split("-")
    .slice(4)
    .every((part) => Number(part) <= 0xffffffff);
}
const FIELDS = Object.freeze([
  "schema",
  "keyId",
  "purpose",
  "device",
  "project",
  "ownerSid",
  "sequence",
  "revision",
  "journalSha256",
  "nativePairManifestSha256",
  "msiSha256",
  "msiBytes",
  "issuedAt",
  "expiresAt",
]);
function reject() {
  throw new Error("WINDOWS_NATIVE_ACTIVATION_GRANT_UNVERIFIED");
}
function exact(value, fields) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
function canonicalGrant(grant) {
  if (
    !exact(grant, FIELDS) ||
    grant.schema !== 1 ||
    grant.keyId !== "kmj-release-2026" ||
    grant.purpose !== "native-scm-activation-installer-v1" ||
    typeof grant.device !== "string" ||
    !SCOPE.test(grant.device) ||
    typeof grant.project !== "string" ||
    !SCOPE.test(grant.project) ||
    !canonicalOwnerSid(grant.ownerSid) ||
    typeof grant.revision !== "string" ||
    !SHA40.test(grant.revision) ||
    typeof grant.journalSha256 !== "string" ||
    !SHA64.test(grant.journalSha256) ||
    grant.journalSha256 === ZERO_SHA256 ||
    typeof grant.nativePairManifestSha256 !== "string" ||
    !SHA64.test(grant.nativePairManifestSha256) ||
    grant.nativePairManifestSha256 === ZERO_SHA256 ||
    typeof grant.msiSha256 !== "string" ||
    !SHA64.test(grant.msiSha256) ||
    grant.msiSha256 === ZERO_SHA256 ||
    !Number.isSafeInteger(grant.sequence) ||
    grant.sequence < 1 ||
    !Number.isSafeInteger(grant.msiBytes) ||
    grant.msiBytes < 1024 ||
    grant.msiBytes > 32 * 1024 * 1024 ||
    !Number.isSafeInteger(grant.issuedAt) ||
    !Number.isSafeInteger(grant.expiresAt) ||
    grant.issuedAt < 1 ||
    grant.issuedAt > MAX_NATIVE_TIMESTAMP ||
    grant.expiresAt > MAX_NATIVE_TIMESTAMP ||
    grant.expiresAt <= grant.issuedAt ||
    grant.expiresAt - grant.issuedAt > 3600
  )
    reject();
  // The native verifier accepts exactly this field order. Proposal objects
  // may arrive in any insertion order, but the signer and raw-byte verifier
  // must share the native wire format before an owner approves its digest.
  const canonical = Object.fromEntries(FIELDS.map((key) => [key, grant[key]]));
  const raw = Buffer.from(JSON.stringify(canonical), "utf8");
  if (raw.length > 4096) reject();
  return raw;
}

// Elite signer signs ONLY this exact ordered, explicit-purpose manifest. The
// proposal is pure data and cannot sign, start services, or authorize update.
export function prepareWindowsNativeActivationGrant(request) {
  return canonicalGrant(request);
}

// Native Windows Installer activation MUST consume a fresh, single-use grant
// for this exact installed sequence, not historical first-install enrollment.
// Signature proof alone never performs an installer action or establishes LIVE.
export function verifyWindowsNativeActivationGrant(
  raw,
  detachedSignature,
  publicPem,
  expected,
  now,
) {
  if (
    !Buffer.isBuffer(raw) ||
    raw.length < 1 ||
    raw.length > 4096 ||
    !Number.isSafeInteger(now) ||
    now < 1 ||
    typeof publicPem !== "string" ||
    !publicPem.startsWith("-----BEGIN PUBLIC KEY-----") ||
    publicPem.length > 8192 ||
    publicPem.includes("PRIVATE KEY")
  )
    reject();
  let grant;
  try {
    grant = JSON.parse(raw.toString("utf8"));
    if (!canonicalGrant(grant).equals(raw)) reject();
  } catch {
    reject();
  }
  if (
    now < grant.issuedAt ||
    now >= grant.expiresAt ||
    !exact(expected, [
      "device",
      "project",
      "ownerSid",
      "sequence",
      "revision",
      "journalSha256",
      "nativePairManifestSha256",
      "msiSha256",
      "msiBytes",
    ]) ||
    [
      "device",
      "project",
      "ownerSid",
      "sequence",
      "revision",
      "journalSha256",
      "nativePairManifestSha256",
      "msiSha256",
      "msiBytes",
    ].some((key) => expected[key] !== grant[key])
  )
    reject();
  try {
    const key = createPublicKey(publicPem);
    if (
      key.asymmetricKeyType !== "ed25519" ||
      createHash("sha256")
        .update(key.export({ type: "spki", format: "der" }))
        .digest("hex") !== ELITE_KEY_FINGERPRINT
    )
      reject();
    verifyWindowsNativePairSignature(raw, detachedSignature, key);
  } catch {
    reject();
  }
  return {
    eliteSignatureVerified: true,
    exactInstalledScopeVerified: true,
    freshApprovalVerified: true,
    msiSha256: grant.msiSha256,
    msiBytes: grant.msiBytes,
    // OS owner-session token and protected machine state still need separate
    // readback before an explicitly owner-approved Installer launch.
    ownerTokenVerified: false,
    installerLaunched: false,
    activationVerified: false,
    agentHealthVerified: false,
  };
}
