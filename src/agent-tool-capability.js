// Authenticated, per-agent-session protocol compatibility evidence.
// The gateway must not forward a targeted claim to a legacy agent whose
// installed tools cannot safely choose a specific task. This negotiation
// is NOT a signed binary, process identity or deployment attestation.
const DIGEST = /^[a-f0-9]{64}$/;
export const TARGETED_AUTOPILOT_CLAIM = 1;
export const CAPABILITY_MAX_AGE_MS = 120000;

export function targetedClaimEvidence(
  advertised,
  tokenHash,
  now = Date.now(),
) {
  if (
    advertised !== TARGETED_AUTOPILOT_CLAIM ||
    typeof tokenHash !== "string" ||
    !DIGEST.test(tokenHash) ||
    !Number.isSafeInteger(now) ||
    now <= 0
  )
    return null;
  return { credentialHash: tokenHash, observedAt: now };
}

export function targetedClaimReady(
  evidence,
  tokenHash,
  now = Date.now(),
) {
  return (
    evidence !== null &&
    typeof evidence === "object" &&
    typeof tokenHash === "string" &&
    DIGEST.test(tokenHash) &&
    evidence.credentialHash === tokenHash &&
    Number.isSafeInteger(evidence.observedAt) &&
    evidence.observedAt > 0 &&
    Number.isSafeInteger(now) &&
    now >= evidence.observedAt &&
    now - evidence.observedAt <= CAPABILITY_MAX_AGE_MS
  );
}

// An old concurrent poller must not be able to collect a selected-task
// claim merely because a newer agent with the same device id advertised it.
export function mayDeliverToAgentPoller(
  job,
  advertised,
) {
  return (
    job?.tool !== "autopilot_claim" ||
    job.args?.task === undefined ||
    advertised === TARGETED_AUTOPILOT_CLAIM
  );
}
