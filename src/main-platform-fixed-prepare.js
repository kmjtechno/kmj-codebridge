// Fixed Main Platform prepare orchestration core. Source-only: requires a
// separately reviewed authenticated gateway, durable root admission fence,
// and fixed Supervisor staging adapter. No production or approval action.
function exactRequest(request) {
  return (
    request !== null &&
    typeof request === "object" &&
    Object.getPrototypeOf(request) === Object.prototype &&
    Object.keys(request).length === 2 &&
    Object.hasOwn(request, "candidateSha") &&
    Object.hasOwn(request, "expectedLiveRelease") &&
    typeof request.candidateSha === "string" &&
    request.candidateSha.length === 40 &&
    /^[a-f0-9]{40}$/.test(request.candidateSha) &&
    typeof request.expectedLiveRelease === "string" &&
    request.expectedLiveRelease.length === 21 &&
    /^platform-[a-f0-9]{12}$/.test(request.expectedLiveRelease)
  );
}

export function prepareDecision(request, evidence, now) {
  const sha = (v) =>
    typeof v === "string" && v.length === 40 && /^[a-f0-9]{40}$/.test(v);
  const blocked = (reason) => ({ state: "BLOCKED", reason });
  if (!exactRequest(request)) return blocked("INVALID_EXACT_REQUEST");
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    !evidence ||
    !Number.isSafeInteger(evidence.observedAt) ||
    evidence.observedAt <= 0 ||
    evidence.observedAt > now ||
    now - evidence.observedAt > 60_000
  )
    return blocked("EVIDENCE_STALE_OR_UNKNOWN");
  const {
    mainSha,
    stagingApprovedSha,
    exactCi,
    independentReview,
    ownerPolicy,
    production,
    staging,
  } = evidence;
  const candidate = request.candidateSha;
  if (mainSha !== candidate || stagingApprovedSha !== candidate)
    return blocked("PROTECTED_SOURCE_REF_MISMATCH");
  if (
    exactCi !== "pass" ||
    independentReview !== "pass" ||
    ownerPolicy !== "pass"
  )
    return blocked("PROTECTED_SOURCE_ADMISSION_REQUIRED");
  if (
    !production ||
    production.currentRelease !== request.expectedLiveRelease ||
    production.nginxActive !== true ||
    production.phpFpmActive !== true
  )
    return blocked("LIVE_PREDECESSOR_OR_HEALTH_MISMATCH");
  if (production.currentRelease === "platform-" + candidate.slice(0, 12))
    return blocked("CANDIDATE_PREFIX_ALREADY_LIVE_RECHECK_REQUIRED");
  if (!staging || !sha(staging.currentSha))
    return blocked("STAGING_IDENTITY_UNKNOWN");
  if (staging.currentSha === candidate)
    return {
      state: "STAGED_NOT_ADMITTED",
      reason: "EXACT_RECEIPT_AND_SEPARATE_APPROVAL_REQUIRED",
    };
  if (
    staging.approvedSha !== candidate ||
    staging.expectedCurrentSha !== staging.currentSha ||
    staging.expectedProductionRelease !== request.expectedLiveRelease ||
    staging.currentProductionRelease !== request.expectedLiveRelease ||
    staging.productionUnchanged !== true ||
    staging.unitInstalled !== true ||
    staging.ready !== true ||
    !Array.isArray(staging.blockers) ||
    staging.blockers.length !== 0 ||
    staging.stagingPolicyContract !== "approval-gated-digests-v2"
  )
    return blocked("FIXED_STAGING_ADMISSION_REQUIRED");
  return {
    state: "STAGING_ACTION_AVAILABLE",
    reason: "EXACT_STAGING_ONLY",
    approvedSha: candidate,
    expectedCurrentSha: staging.currentSha,
  };
}

export async function runFixedPrepareStep(request, trusted) {
  // Server-internal dependency injection only. Never expose these callbacks as
  // user input. reserve() must durably fence the exact staging operation.
  const result = (state, reason) => ({
    state,
    reason,
    activation: "NOT_ATTEMPTED",
    approvalMutation: "NONE",
  });
  let phase = "preflight";
  try {
    if (!exactRequest(request))
      return result("BLOCKED", "INVALID_EXACT_REQUEST");
    const pinned = Object.freeze({
      candidateSha: request.candidateSha,
      expectedLiveRelease: request.expectedLiveRelease,
    });
    const allowed = async () => (await trusted.authorize(pinned)) === true;
    if (!(await allowed())) return result("BLOCKED", "OWNER_SCOPE_REQUIRED");
    const first = prepareDecision(
      pinned,
      await trusted.readEvidence(),
      trusted.now(),
    );
    if (first.state !== "STAGING_ACTION_AVAILABLE")
      return result(first.state, first.reason);
    const fixed = Object.freeze({
      approvedSha: first.approvedSha,
      expectedCurrentSha: first.expectedCurrentSha,
      confirmation: "DEPLOY_APPROVED_STAGING_RELEASE",
    });
    const reservation = Object.freeze({
      project: "kmj-main-platform",
      action: "fixed-staging-deploy",
      candidateSha: first.approvedSha,
      expectedStagingSha: first.expectedCurrentSha,
      expectedLiveRelease: pinned.expectedLiveRelease,
    });
    if (!(await allowed())) return result("BLOCKED", "OWNER_SCOPE_REQUIRED");
    phase = "reservation";
    if ((await trusted.reserve(reservation)) !== true)
      return result("BLOCKED", "DURABLE_FENCE_UNAVAILABLE_OR_ALREADY_RESERVED");
    // Retain the fence on every outcome, including drift, exceptions and
    // acceptance. Only independent protected reconciliation may clear it.
    phase = "fenced";
    if (!(await allowed()))
      return result("FENCED_RECONCILE_REQUIRED", "OWNER_SCOPE_CHANGED");
    const second = prepareDecision(
      pinned,
      await trusted.readEvidence(),
      trusted.now(),
    );
    if (
      second.state !== first.state ||
      second.approvedSha !== first.approvedSha ||
      second.expectedCurrentSha !== first.expectedCurrentSha
    )
      return result(
        "FENCED_RECONCILE_REQUIRED",
        "ADMISSION_CHANGED_BEFORE_DISPATCH",
      );
    if (!(await allowed()))
      return result("FENCED_RECONCILE_REQUIRED", "OWNER_SCOPE_CHANGED");
    // The fixed root adapter must atomically check the reservation and its
    // expected live predecessor at admission, not merely repeat an earlier
    // gateway read. The existing unbound receipt-refresh RPCs are not used.
    const ack = await trusted.deployApprovedStaging(fixed, reservation);
    if (ack?.accepted !== true)
      return result("FENCED_RECONCILE_REQUIRED", "STAGING_ACK_UNVERIFIED");
    return result(
      "STAGING_REQUEST_ACCEPTED",
      "INDEPENDENT_STAGING_READBACK_REQUIRED",
    );
  } catch {
    if (phase === "preflight")
      return result("BLOCKED", "PREPARE_EVIDENCE_UNAVAILABLE");
    return result(
      "FENCED_RECONCILE_REQUIRED",
      phase === "reservation"
        ? "FENCE_OUTCOME_UNKNOWN"
        : "STAGING_OUTCOME_UNKNOWN",
    );
  }
}
