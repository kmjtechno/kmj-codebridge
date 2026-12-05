import { createHash, createPublicKey } from "node:crypto";
import { verifyWindowsNativePairSignature } from "./windows-native-signed-pair.js";

// Data-only maintenance authorization contract. A signed enrollment or first
// activation grant is NOT an SCM deletion/restore capability. No signer,
// private key, file access, service operation or release promotion lives here.
const PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const SHA40 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;
const SERVICE = "KMJ-CodeBridge-SupervisorV2";
const MAX_TIME = 253402300799;
const FIELDS = [
  "device",
  "project",
  "ownerSid",
  "enrollmentId",
  "sequence",
  "revision",
  "serviceName",
  "originalJournalSha256",
  "stoppedServicePreimageSha256",
  "predecessorBackupSha256",
  "replacementPairSha256",
  "installerSha256",
  "grantId",
  "issuedAt",
  "expiresAt",
];
const ZERO_HASH = "0".repeat(64);

function reject() {
  throw new Error("WINDOWS_NATIVE_MAINTENANCE_GRANT_UNVERIFIED");
}
function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}
function ownerAccountSid(value) {
  if (typeof value !== "string" || value.length > 184) return false;
  const segments = value.split("-");
  if (
    segments.length !== 8 ||
    segments[0] !== "S" ||
    segments[1] !== "1" ||
    !(
      (segments[2] === "5" && segments[3] === "21") ||
      (segments[2] === "12" && segments[3] === "1")
    )
  )
    return false;
  return segments
    .slice(4)
    .every(
      (part) =>
        /^(0|[1-9][0-9]{0,9})$/.test(part) && Number(part) <= 0xffffffff,
    );
}
function validTime(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_TIME;
}
function nonzeroHash(value) {
  return matches(value, SHA256) && value !== ZERO_HASH;
}

// Canonical unsigned grant bytes. These are merely reviewable DATA, not
// approval, proof of protected predecessor or a signed mutation authority.
export function prepareNativeMaintenanceGrant(request) {
  if (
    !exactKeys(request, FIELDS) ||
    !matches(request.device, SCOPE) ||
    !matches(request.project, SCOPE) ||
    !ownerAccountSid(request.ownerSid) ||
    !matches(request.enrollmentId, NONCE) ||
    request.enrollmentId === "0".repeat(32) ||
    !Number.isSafeInteger(request.sequence) ||
    request.sequence < 1 ||
    !matches(request.revision, SHA40) ||
    request.serviceName !== SERVICE ||
    !nonzeroHash(request.originalJournalSha256) ||
    !nonzeroHash(request.stoppedServicePreimageSha256) ||
    !nonzeroHash(request.predecessorBackupSha256) ||
    !nonzeroHash(request.replacementPairSha256) ||
    !nonzeroHash(request.installerSha256) ||
    !matches(request.grantId, NONCE) ||
    request.grantId === "0".repeat(32) ||
    !validTime(request.issuedAt) ||
    !validTime(request.expiresAt) ||
    request.expiresAt <= request.issuedAt ||
    request.expiresAt - request.issuedAt > 600
  )
    reject();
  const grant = {
    schema: 1,
    keyId: "kmj-release-2026",
    purpose: "native-clean-reinstall-maintenance-v1",
    ...Object.fromEntries(FIELDS.map((key) => [key, request[key]])),
  };
  const raw = Buffer.from(JSON.stringify(grant), "utf8");
  if (raw.length > 4096) reject();
  return raw;
}

// Reconstitution prohibits duplicate JSON keys, reordered fields, escaped
// aliases, noncanonical numbers, trailing data and changed UTF-8 encodings.
export function parseNativeMaintenanceGrant(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 1 || raw.length > 4096) reject();
  let value;
  try {
    value = JSON.parse(raw.toString("utf8"));
  } catch {
    reject();
  }
  if (
    !exactKeys(value, ["schema", "keyId", "purpose", ...FIELDS]) ||
    value.schema !== 1 ||
    value.keyId !== "kmj-release-2026" ||
    value.purpose !== "native-clean-reinstall-maintenance-v1"
  )
    reject();
  const request = Object.fromEntries(FIELDS.map((key) => [key, value[key]]));
  if (!prepareNativeMaintenanceGrant(request).equals(raw)) reject();
  return value;
}

// A valid Ed25519 signature and exact request bindings remain insufficient
// without protected one-time grant consumption, independently held ORIGINAL
// service/journal/backup bytes, allowed installer, elevated owner-token
// evidence, exclusive fence and durable rollback. This API never authorizes.
export function verifyNativeMaintenanceGrant(
  raw,
  signature,
  pem,
  expected,
  now,
) {
  const grant = parseNativeMaintenanceGrant(raw);
  if (
    !prepareNativeMaintenanceGrant(expected).equals(raw) ||
    !validTime(now) ||
    now < grant.issuedAt ||
    now >= grant.expiresAt ||
    typeof pem !== "string" ||
    pem.length > 8192 ||
    !pem.startsWith("-----BEGIN PUBLIC KEY-----") ||
    pem.includes("PRIVATE KEY")
  )
    reject();
  try {
    const key = createPublicKey(pem);
    if (
      key.asymmetricKeyType !== "ed25519" ||
      createHash("sha256")
        .update(key.export({ type: "spki", format: "der" }))
        .digest("hex") !== PIN
    )
      reject();
    verifyWindowsNativePairSignature(raw, signature, key);
  } catch {
    reject();
  }
  return {
    grant,
    eliteSignatureVerified: true,
    protectedIntentConsumed: false,
    predecessorCustodyVerified: false,
    installedRuntimeVerified: false,
    rollbackVerified: false,
    mutationAuthorized: false,
    activationAuthorized: false,
  };
}
