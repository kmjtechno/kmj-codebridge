// Read-only, caller-reported Main Platform admission diagnosis.
// No action here authorizes or executes a release, approval, or root command.
const SHA = /^[a-f0-9]{40}$/;
const RELEASE = /^platform-[a-f0-9]{12}$/;
const MAX_AGE_MS = 300_000;
const KEYS = [
  "observedAt",
  "mainSha",
  "stagingApprovedSha",
  "stagingSha",
  "liveRelease",
  "approvedSha",
  "expectedCurrentRelease",
  "exactCi",
  "independentReview",
  "ownerPolicy",
  "prepareEnrolled",
  "publicReceipt",
  "recoveryReceipt",
  "activationReady",
];

const sha = (value) => typeof value === "string" && SHA.test(value);
const release = (value) =>
  typeof value === "string" && RELEASE.test(value);
const verdict = (value) => ["pass", "fail", "unknown"].includes(value);

export function diagnoseMainPlatformAdmission(report, now = Date.now()) {
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    report === null ||
    typeof report !== "object" ||
    Object.getPrototypeOf(report) !== Object.prototype ||
    Object.keys(report).length !== KEYS.length ||
    !KEYS.every((key) => Object.hasOwn(report, key)) ||
    !Number.isSafeInteger(report.observedAt) ||
    report.observedAt <= 0 ||
    report.observedAt > now ||
    !sha(report.mainSha) ||
    ![report.stagingApprovedSha, report.stagingSha, report.approvedSha].every(
      (value) => value === null || sha(value),
    ) ||
    ![report.liveRelease, report.expectedCurrentRelease].every(
      (value) => value === null || release(value),
    ) ||
    ![
      report.exactCi,
      report.independentReview,
      report.ownerPolicy,
      report.prepareEnrolled,
      report.publicReceipt,
      report.recoveryReceipt,
      report.activationReady,
    ].every(verdict)
  )
    throw Error("RELEASE_MAIN_PLATFORM_REPORT_INVALID");

  const blockers = [];
  const add = (condition, code) => {
    if (condition) blockers.push(code);
  };
  add(now - report.observedAt > MAX_AGE_MS, "OBSERVATION_STALE");
  add(report.exactCi !== "pass", "EXACT_MAIN_CI_REQUIRED");
  add(report.independentReview !== "pass", "PROTECTED_REVIEW_REQUIRED");
  add(report.ownerPolicy !== "pass", "OWNER_POLICY_REQUIRED");
  add(report.liveRelease === null, "LIVE_PREDECESSOR_UNKNOWN");
  add(
    report.stagingApprovedSha !== report.mainSha,
    "STAGING_APPROVED_REF_MISMATCH",
  );
  add(report.stagingSha !== report.mainSha, "STAGING_CANDIDATE_MISMATCH");
  add(report.prepareEnrolled !== "pass", "FIXED_PREPARE_NOT_ATTESTED");
  add(report.publicReceipt !== "pass", "PUBLIC_RECEIPT_NOT_VERIFIED");
  add(report.recoveryReceipt !== "pass", "RECOVERY_RECEIPT_NOT_VERIFIED");
  add(report.approvedSha !== report.mainSha, "PROTECTED_APPROVAL_SHA_MISMATCH");
  add(
    report.liveRelease === null ||
      report.expectedCurrentRelease !== report.liveRelease,
    "PROTECTED_EXPECTED_CURRENT_RELEASE_MISMATCH",
  );
  add(report.activationReady !== "pass", "ACTIVATION_NOT_ATTESTED");

  const prefixMatches =
    report.liveRelease === "platform-" + report.mainSha.slice(0, 12);
  // A matching shortened path is never proof of an exact deployed revision.
  return {
    schemaVersion: 1,
    state: blockers.length
      ? "REPORTED_BLOCKED"
      : "REPORTED_ADMISSION_RECHECK_REQUIRED",
    candidateSha: report.mainSha,
    reportedLivePrefixMatches: prefixMatches,
    blockers,
    nextGate: blockers[0] ?? "INDEPENDENT_ROOT_READBACK_REQUIRED",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
  };
}
