import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { prepareWindowsNativeActivationGrant } from "../src/windows-native-activation-grant.js";
import { verifyExactNativeActivationApproval } from "../src/windows-native-activation-approval.js";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const now = 1796372400;
const msi = Buffer.alloc(2048, 0x4d);
const grant = () => ({
  schema: 1,
  keyId: "kmj-release-2026",
  purpose: "native-scm-activation-installer-v1",
  device: "p520-codebridge",
  project: "kmj-codebridge",
  ownerSid: "S-1-5-21-2734629729-2540821879-3715402744-1001",
  sequence: 61,
  revision: "a".repeat(40),
  journalSha256: "b".repeat(64),
  nativePairManifestSha256: "c".repeat(64),
  msiSha256: sha(msi),
  msiBytes: msi.length,
  issuedAt: now - 60,
  expiresAt: now + 180,
});
const approval = (g, raw) => ({
  schema: 1,
  consent: "OWNER_APPROVES_EXACT_NATIVE_V2_ACTIVATION",
  grantSha256: sha(raw),
  msiSha256: g.msiSha256,
  journalSha256: g.journalSha256,
  nativePairManifestSha256: g.nativePairManifestSha256,
  ownerSid: g.ownerSid,
  sequence: g.sequence,
  revision: g.revision,
});
const bytes = (x) => Buffer.from(JSON.stringify(x), "utf8");

test("exact root approval binds grant, MSI, journal and enrolled owner", () => {
  const g = grant();
  const raw = prepareWindowsNativeActivationGrant(g);
  const receipt = verifyExactNativeActivationApproval(
    bytes(approval(g, raw)),
    raw,
    msi,
    now,
  );
  assert.equal(receipt.ownerApprovedExactGrantAndMsi, true);
  assert.equal(receipt.signingAuthorityGranted, false);
  assert.equal(receipt.installerExecuted, false);
  assert.equal(receipt.activationVerified, false);
});

test("approval refuses noncanonical grant order before the signer reads its key", () => {
  const g = grant();
  const raw = bytes(Object.fromEntries(Object.entries(g).reverse()));
  assert.throws(
    () =>
      verifyExactNativeActivationApproval(
        bytes(approval(g, raw)),
        raw,
        msi,
        now,
      ),
    /WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED/,
  );
});

test("approval binds the signed MSI length to the actual bytes", () => {
  const g = { ...grant(), msiBytes: msi.length + 1 };
  const raw = prepareWindowsNativeActivationGrant(g);
  assert.throws(
    () =>
      verifyExactNativeActivationApproval(
        bytes(approval(g, raw)),
        raw,
        msi,
        now,
      ),
    /WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED/,
  );
});

test("unsigned, stale, cross-device or wrong-MSI approval always fails", () => {
  const g = grant();
  const raw = prepareWindowsNativeActivationGrant(g);
  const base = approval(g, raw);
  const modified = [
    { ...base, consent: "OWNER_APPROVES_PINNED_FAST_RELEASE" },
    { ...base, grantSha256: "a".repeat(64) },
    { ...base, msiSha256: "a".repeat(64) },
    { ...base, journalSha256: "a".repeat(64) },
    { ...base, nativePairManifestSha256: "a".repeat(64) },
    { ...base, ownerSid: "S-1-5-21-1-2-3-1001" },
    { ...base, sequence: 62 },
    { ...base, revision: "f".repeat(40) },
    { ...base, extra: "unexpected" },
  ];
  for (const value of modified) {
    assert.throws(
      () => verifyExactNativeActivationApproval(bytes(value), raw, msi, now),
      /WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED/,
    );
  }
  assert.throws(
    () =>
      verifyExactNativeActivationApproval(
        bytes(base),
        raw,
        Buffer.alloc(2048, 0x41),
        now,
      ),
    /WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED/,
  );
  for (const time of [now - 61, now + 180]) {
    assert.throws(
      () => verifyExactNativeActivationApproval(bytes(base), raw, msi, time),
      /WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED/,
    );
  }
  assert.throws(
    () =>
      verifyExactNativeActivationApproval(
        Buffer.concat([bytes(base), Buffer.from("\n")]),
        raw,
        msi,
        now,
      ),
    /WINDOWS_NATIVE_ACTIVATION_OWNER_APPROVAL_UNVERIFIED/,
  );
});
