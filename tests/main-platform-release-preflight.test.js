import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseMainPlatformAdmission } from "../src/main-platform-release-preflight.js";

const NOW = 1_800_000_000_000;
const MAIN = "a".repeat(40);
const OLD = "b".repeat(40);
const LIVE = "platform-" + OLD.slice(0, 12);

function report(overrides = {}) {
  return {
    observedAt: NOW,
    mainSha: MAIN,
    stagingApprovedSha: MAIN,
    stagingSha: MAIN,
    liveRelease: LIVE,
    approvedSha: MAIN,
    expectedCurrentRelease: LIVE,
    exactCi: "pass",
    independentReview: "pass",
    ownerPolicy: "pass",
    prepareEnrolled: "pass",
    publicReceipt: "pass",
    recoveryReceipt: "pass",
    activationReady: "pass",
    ...overrides,
  };
}

test("all-pass report never authorizes or claims LIVE", () => {
  const result = diagnoseMainPlatformAdmission(report(), NOW);
  assert.equal(result.state, "REPORTED_ADMISSION_RECHECK_REQUIRED");
  assert.equal(result.authorization, "NONE");
  assert.equal(result.execution, "NOT_PERFORMED");
  assert.deepEqual(result.blockers, []);
});

test("real ref drift and stale protected predecessor remain separate blockers", () => {
  const result = diagnoseMainPlatformAdmission(
    report({
      stagingApprovedSha: OLD,
      stagingSha: OLD,
      approvedSha: OLD,
      expectedCurrentRelease: "platform-" + "c".repeat(12),
      publicReceipt: "fail",
      recoveryReceipt: "fail",
      prepareEnrolled: "unknown",
      activationReady: "fail",
    }),
    NOW,
  );
  assert.equal(result.nextGate, "STAGING_APPROVED_REF_MISMATCH");
  assert.deepEqual(result.blockers, [
    "STAGING_APPROVED_REF_MISMATCH",
    "STAGING_CANDIDATE_MISMATCH",
    "FIXED_PREPARE_NOT_ATTESTED",
    "PUBLIC_RECEIPT_NOT_VERIFIED",
    "RECOVERY_RECEIPT_NOT_VERIFIED",
    "PROTECTED_APPROVAL_SHA_MISMATCH",
    "PROTECTED_EXPECTED_CURRENT_RELEASE_MISMATCH",
    "ACTIVATION_NOT_ATTESTED",
  ]);
});

test("CI, review, owner policy and age never disappear", () => {
  const result = diagnoseMainPlatformAdmission(
    report({
      observedAt: NOW - 300_001,
      exactCi: "unknown",
      independentReview: "fail",
      ownerPolicy: "unknown",
    }),
    NOW,
  );
  assert.equal(result.nextGate, "OBSERVATION_STALE");
  assert.deepEqual(result.blockers, [
    "OBSERVATION_STALE",
    "EXACT_MAIN_CI_REQUIRED",
    "PROTECTED_REVIEW_REQUIRED",
    "OWNER_POLICY_REQUIRED",
  ]);
});

test("missing predecessor and unknown approval cannot imply readiness", () => {
  const result = diagnoseMainPlatformAdmission(
    report({ liveRelease: null, expectedCurrentRelease: null }),
    NOW,
  );
  assert.ok(result.blockers.includes("LIVE_PREDECESSOR_UNKNOWN"));
  assert.ok(
    result.blockers.includes("PROTECTED_EXPECTED_CURRENT_RELEASE_MISMATCH"),
  );
});

test("matching 12-character pointer is not a LIVE attestation", () => {
  const pointer = "platform-" + MAIN.slice(0, 12);
  const result = diagnoseMainPlatformAdmission(
    report({ liveRelease: pointer, expectedCurrentRelease: pointer }),
    NOW,
  );
  assert.equal(result.reportedLivePrefixMatches, true);
  assert.equal(result.state, "REPORTED_ADMISSION_RECHECK_REQUIRED");
});

test("malformed and future reports fail closed", () => {
  for (const value of [
    null,
    report({ mainSha: "main" }),
    report({ observedAt: NOW + 1 }),
    report({ exactCi: true }),
    report({ command: "activate" }),
    report({ liveRelease: "../production" }),
  ])
    assert.throws(
      () => diagnoseMainPlatformAdmission(value, NOW),
      /RELEASE_MAIN_PLATFORM_REPORT_INVALID/,
    );
});
