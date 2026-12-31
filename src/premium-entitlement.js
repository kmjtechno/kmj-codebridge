export const COMMERCIAL_PLANS = Object.freeze([
  "community",
  "pro",
  "team",
  "business",
]);

export const CORE_FEATURES = Object.freeze(["read", "write", "execute"]);

export const PREMIUM_FEATURES = Object.freeze([
  "hosted_linking",
  "extended_history",
  "team_policy",
  "audit_export",
  "priority_support",
  "enterprise_identity",
]);

export const ALLOWED_ENTITLEMENT_FEATURES = Object.freeze([
  ...CORE_FEATURES,
  ...PREMIUM_FEATURES,
]);

// Aligned with latest launch plan (docs/PRICING.md): 14-day card-free Pro trial.
export const MAX_TRIAL_DURATION_SECONDS = 14 * 86400;

export const PLAN_FEATURE_ALLOWLIST = Object.freeze({
  community: Object.freeze([...CORE_FEATURES]),
  pro: Object.freeze([...CORE_FEATURES, "hosted_linking", "extended_history"]),
  team: Object.freeze([
    ...CORE_FEATURES,
    "hosted_linking",
    "extended_history",
    "team_policy",
    "audit_export",
    "priority_support",
  ]),
  business: Object.freeze([...ALLOWED_ENTITLEMENT_FEATURES]),
});

export function isAllowedFeature(feature) {
  return (
    typeof feature === "string" &&
    ALLOWED_ENTITLEMENT_FEATURES.includes(feature)
  );
}

export function validateCommercialClaims(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, code: "LICENSE_CLAIMS" };
  }

  if (payload.plan !== undefined) {
    if (
      typeof payload.plan !== "string" ||
      !COMMERCIAL_PLANS.includes(payload.plan)
    ) {
      return { ok: false, code: "LICENSE_PLAN" };
    }
    if (payload.owner_unlimited !== true) {
      const allowedForPlan = PLAN_FEATURE_ALLOWLIST[payload.plan];
      if (
        !Array.isArray(payload.features) ||
        payload.features.some((f) => !allowedForPlan.includes(f))
      ) {
        return { ok: false, code: "LICENSE_PLAN_FEATURES" };
      }
    }
  } else if (
    payload.owner_unlimited !== true &&
    Array.isArray(payload.features) &&
    payload.features.some((f) => PREMIUM_FEATURES.includes(f))
  ) {
    // Premium feature claims require an explicit signed commercial plan
    // (or signed owner_unlimited authority).
    return { ok: false, code: "LICENSE_PLAN_REQUIRED" };
  }

  if (payload.trial !== undefined) {
    const trial = payload.trial;
    if (
      !trial ||
      typeof trial !== "object" ||
      Array.isArray(trial) ||
      !Number.isSafeInteger(trial.started_at) ||
      !Number.isSafeInteger(trial.ends_at) ||
      typeof trial.converted !== "boolean"
    ) {
      return { ok: false, code: "LICENSE_TRIAL" };
    }
    if (
      trial.started_at < 0 ||
      trial.ends_at <= trial.started_at ||
      trial.ends_at - trial.started_at > MAX_TRIAL_DURATION_SECONDS
    ) {
      return { ok: false, code: "LICENSE_TRIAL_WINDOW" };
    }
    if (payload.plan !== "pro") {
      return { ok: false, code: "LICENSE_TRIAL_PLAN" };
    }
  }

  return { ok: true };
}

export function evaluateEffectiveEntitlement(
  entitlement,
  now = Math.floor(Date.now() / 1000),
) {
  if (!entitlement || typeof entitlement !== "object") {
    return null;
  }

  if (entitlement.state === "REVOKED") {
    return {
      ...entitlement,
      effectivePlan: "community",
      effectiveFeatures: [],
      trialState: entitlement.trial ? "REVOKED" : "NONE",
      preserveProjectData: true,
    };
  }

  const trial = entitlement.trial;
  if (trial && typeof trial === "object") {
    if (trial.converted === true) {
      return {
        ...entitlement,
        effectivePlan: entitlement.plan ?? "pro",
        effectiveFeatures: [...(entitlement.features ?? [])],
        trialState: "CONVERTED",
        preserveProjectData: true,
      };
    }

    if (now >= trial.ends_at) {
      // Per PRICING.md & PREMIUM-ROADMAP.md: trial expiry returns account to
      // Community without deleting customer-owned project data.
      return {
        ...entitlement,
        effectivePlan: "community",
        effectiveFeatures: (entitlement.features ?? []).filter((f) =>
          CORE_FEATURES.includes(f),
        ),
        effectiveLimits: {
          ...(entitlement.limits ?? {}),
          concurrent_jobs: 1,
          devices: 1,
        },
        trialState: "EXPIRED_TO_COMMUNITY",
        preserveProjectData: true,
      };
    }

    return {
      ...entitlement,
      effectivePlan: entitlement.plan ?? "pro",
      effectiveFeatures: [...(entitlement.features ?? [])],
      trialState: "ACTIVE_TRIAL",
      trialRemainingSeconds: Math.max(0, trial.ends_at - now),
      preserveProjectData: true,
    };
  }

  return {
    ...entitlement,
    effectivePlan: entitlement.plan ?? "community",
    effectiveFeatures: [...(entitlement.features ?? [])],
    trialState: "NONE",
    preserveProjectData: true,
  };
}

export function hasCommercialFeature(
  entitlement,
  feature,
  now = Math.floor(Date.now() / 1000),
) {
  if (!isAllowedFeature(feature)) return false;
  if (
    !entitlement ||
    (entitlement.state !== "ACTIVE" && entitlement.state !== "GRACE")
  ) {
    return false;
  }
  const effective = evaluateEffectiveEntitlement(entitlement, now);
  return (
    effective !== null &&
    Array.isArray(effective.effectiveFeatures) &&
    effective.effectiveFeatures.includes(feature)
  );
}
