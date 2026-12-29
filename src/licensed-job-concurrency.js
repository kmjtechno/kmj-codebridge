// Align local runner slots with a freshly verified per-device entitlement.
// This changes scheduling admission only: it never signs, enrolls or updates
// an agent, and never invents four jobs without an authentic owner lease.
export function authorizedJobConcurrency(entitlement) {
  const limit = entitlement?.limits?.concurrent_jobs;
  // Operational ceiling per Elite runner. Never expand a smaller grant.
  const elite =
    entitlement?.device === "kmj-codebridge-elite" ||
    entitlement?.device === "kmj-elite-main-platform";
  return Array.isArray(entitlement?.features) &&
    entitlement.features.includes("execute") &&
    Number.isSafeInteger(limit) &&
    limit >= 1
    ? Math.min(limit, elite ? 5 : Number.MAX_SAFE_INTEGER)
    : 0;
}

export function refreshLicensedJobCapacity(runner, licenseProvider) {
  let limit = 0;
  try {
    // A signed lease is verified (including device, expiry and revocation)
    // by licenseProvider. No cached unsigned claim is trusted here.
    limit = authorizedJobConcurrency(licenseProvider());
  } catch {
    // Lost, invalid, replayed or revoked grants must deny new execution
    // rather than leaving yesterday's higher concurrent-job limit in use.
  }
  runner.maxConcurrent = limit;
  return limit;
}
