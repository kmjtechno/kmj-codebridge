import { createHash, createPublicKey } from "node:crypto";
import { verifyWindowsNativePairSignature } from "./windows-native-signed-pair.js";

const PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-f0-9]{32}$/;
const FIELDS = [
  "device",
  "project",
  "ownerSid",
  "enrollmentId",
  "sequence",
  "revision",
  "issuedAt",
  "expiresAt",
];
const MAX_TIME = 253402300799;

function reject() {
  throw new Error("WINDOWS_NATIVE_OWNER_GRANT_UNVERIFIED");
}

function exactKeys(value, fields) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}

function stringMatches(value, pattern) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function accountSid(value) {
  if (typeof value !== "string" || value.length > 184) return false;
  const parts = value.split("-");
  if (
    parts.length !== 8 ||
    parts[0] !== "S" ||
    parts[1] !== "1" ||
    !(
      (parts[2] === "5" && parts[3] === "21") ||
      (parts[2] === "12" && parts[3] === "1")
    )
  )
    return false;
  return parts
    .slice(4)
    .every(
      (part) =>
        stringMatches(part, /^(0|[1-9][0-9]{0,9})$/) &&
        Number(part) <= 0xffffffff,
    );
}

function time(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_TIME;
}

// Same ordered UTF-8 bytes as native_owner_enrollment-v1 C++ parser.
// This pure function is not approval, owner enrollment, signing or publish.
export function prepareNativeOwnerGrant(request) {
  if (
    !exactKeys(request, FIELDS) ||
    !stringMatches(request.device, SCOPE) ||
    !stringMatches(request.project, SCOPE) ||
    !accountSid(request.ownerSid) ||
    !stringMatches(request.enrollmentId, ID) ||
    request.enrollmentId === "0".repeat(32) ||
    !Number.isSafeInteger(request.sequence) ||
    request.sequence < 1 ||
    !stringMatches(request.revision, SHA) ||
    !time(request.issuedAt) ||
    !time(request.expiresAt) ||
    request.expiresAt <= request.issuedAt ||
    request.expiresAt - request.issuedAt > 86400
  )
    reject();

  const grant = {
    schema: 1,
    keyId: "kmj-release-2026",
    purpose: "native-owner-enrollment-v1",
    device: request.device,
    project: request.project,
    ownerSid: request.ownerSid,
    enrollmentId: request.enrollmentId,
    sequence: request.sequence,
    revision: request.revision,
    issuedAt: request.issuedAt,
    expiresAt: request.expiresAt,
  };
  const raw = Buffer.from(JSON.stringify(grant), "utf8");
  if (raw.length > 2048) reject();
  return raw;
}

export function parseNativeOwnerGrant(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 1 || raw.length > 2048) reject();
  let grant;
  try {
    grant = JSON.parse(raw.toString("utf8"));
  } catch {
    reject();
  }
  if (
    !exactKeys(grant, ["schema", "keyId", "purpose", ...FIELDS]) ||
    grant.schema !== 1 ||
    grant.keyId !== "kmj-release-2026" ||
    grant.purpose !== "native-owner-enrollment-v1"
  )
    reject();
  const request = Object.fromEntries(FIELDS.map((key) => [key, grant[key]]));
  // Reject duplicate keys, reordered keys, escapes, trailing data and
  // noncanonical encodings even if JSON.parse accepts them.
  if (!prepareNativeOwnerGrant(request).equals(raw)) reject();
  return grant;
}

// An independently admitted exact local approval must match all fields.
// Generic stable release auto-sign policy is NOT owner-grant consent.
// This checks data only; the caller must attest approval file provenance,
// owner identity and protected signer installation before accessing a key.
export function prepareNativeOwnerGrantForSigning(
  request,
  approved,
  runtimePlan,
  now,
) {
  const raw = prepareNativeOwnerGrant(request);
  const approvedRaw = prepareNativeOwnerGrant(approved);
  if (
    !raw.equals(approvedRaw) ||
    runtimePlan?.state !== "NEW_SIGNED_RELEASE_CANDIDATE" ||
    runtimePlan.sequence !== request.sequence ||
    runtimePlan.revision !== request.revision ||
    !time(now) ||
    now < request.issuedAt ||
    now >= request.expiresAt
  )
    reject();
  return {
    raw,
    grantSha256: createHash("sha256").update(raw).digest("hex"),
    exactApprovalDataMatches: true,
    signatureVerified: false,
    signingAuthorized: false,
    activationAuthorized: false,
  };
}

// Verify the final immutable bytes using only the existing pinned public key.
// No private-key input, key selection, signer invocation or file writes.
export function verifyNativeOwnerGrant(raw, signature, pem, expected, now) {
  const grant = parseNativeOwnerGrant(raw);
  if (
    !prepareNativeOwnerGrant(expected).equals(raw) ||
    !time(now) ||
    now < grant.issuedAt ||
    now >= grant.expiresAt ||
    typeof pem !== "string" ||
    pem.length > 8192 ||
    !pem.startsWith("-----BEGIN PUBLIC KEY-----") ||
    pem.includes("PRIVATE KEY")
  )
    reject();
  let key;
  try {
    key = createPublicKey(pem);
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
    localOwnerTokenVerified: false,
    activationAuthorized: false,
  };
}
