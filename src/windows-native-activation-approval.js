import { createHash } from "node:crypto";
import { prepareWindowsNativeActivationGrant } from "./windows-native-activation-grant.js";

const CONSENT = "OWNER_APPROVES_EXACT_NATIVE_V2_ACTIVATION";
const FIELDS = [
  "schema",
  "consent",
  "grantSha256",
  "msiSha256",
  "journalSha256",
  "nativePairManifestSha256",
  "ownerSid",
  "sequence",
  "revision",
];

function reject() {
  throw new Error("WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED");
}
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// Pure, exact-byte admission of the root-owned, *activation-specific* owner
// approval for Elite. Does not access keys, authorize SCM or run an installer.
// The root-side issuer independently verifies every source file ownership and
// mode, the installed review pin, current host and non-root signer identity.
export function verifyExactNativeActivationApproval(
  approvalRaw,
  grantRaw,
  msiBytes,
  now,
) {
  if (
    !Buffer.isBuffer(approvalRaw) ||
    approvalRaw.length < 1 ||
    approvalRaw.length > 4096 ||
    !Buffer.isBuffer(grantRaw) ||
    grantRaw.length < 1 ||
    grantRaw.length > 4096 ||
    !Buffer.isBuffer(msiBytes) ||
    msiBytes.length < 1024 ||
    msiBytes.length > 32 * 1024 * 1024 ||
    !Number.isSafeInteger(now) ||
    now < 1
  )
    reject();
  let approval, grant;
  try {
    approval = JSON.parse(approvalRaw.toString("utf8"));
    grant = JSON.parse(grantRaw.toString("utf8"));
    if (!prepareWindowsNativeActivationGrant(grant).equals(grantRaw)) reject();
  } catch {
    reject();
  }

  if (
    !approval ||
    typeof approval !== "object" ||
    Array.isArray(approval) ||
    Object.keys(approval).length !== FIELDS.length ||
    FIELDS.some((key) => !Object.hasOwn(approval, key)) ||
    approval.schema !== 1 ||
    approval.consent !== CONSENT ||
    approval.grantSha256 !== sha256(grantRaw) ||
    approval.msiSha256 !== sha256(msiBytes) ||
    approval.msiSha256 !== grant.msiSha256 ||
    grant.msiBytes !== msiBytes.length ||
    approval.journalSha256 !== grant.journalSha256 ||
    approval.nativePairManifestSha256 !== grant.nativePairManifestSha256 ||
    approval.ownerSid !== grant.ownerSid ||
    approval.sequence !== grant.sequence ||
    approval.revision !== grant.revision ||
    now < grant.issuedAt ||
    now >= grant.expiresAt ||
    !Buffer.from(JSON.stringify(approval), "utf8").equals(approvalRaw)
  )
    reject();
  return {
    ownerApprovedExactGrantAndMsi: true,
    grantSha256: approval.grantSha256,
    journalSha256: grant.journalSha256,
    msiSha256: grant.msiSha256,
    signingAuthorityGranted: false,
    installerExecuted: false,
    activationVerified: false,
  };
}
