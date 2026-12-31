import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyEntitlement } from "../src/license.js";
import {
  COMMERCIAL_PLANS,
  MAX_TRIAL_DURATION_SECONDS,
  evaluateEffectiveEntitlement,
  hasCommercialFeature,
  validateCommercialClaims,
} from "../src/premium-entitlement.js";

const now = 1800000000;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const keys = {
  "kid-1": publicKey.export({ type: "spki", format: "pem" }).toString(),
};
const binding = { tenant: "tenant-1", device: "dev-1" };

function signToken(overrides = {}) {
  const header = Buffer.from(
    JSON.stringify({ alg: "EdDSA", kid: "kid-1" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      product: "KMJ_CODEBRIDGE",
      tenant: binding.tenant,
      device: binding.device,
      license_id: "lic-1",
      activation_id: "act-1",
      jti: "jti-1",
      iat: now - 60,
      nbf: now - 60,
      exp: now + 86400 * 40,
      grace_until: now + 86400 * 40 + 3600,
      sequence: 1,
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: 1, devices: 1 },
      ...overrides,
    }),
  ).toString("base64url");
  const sig = sign(
    null,
    Buffer.from(`${header}.${payload}`),
    privateKey,
  ).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

test("commercial plans include community, pro, team, and business", () => {
  assert.deepEqual(COMMERCIAL_PLANS, ["community", "pro", "team", "business"]);
});

test("validates plan-scoped features and rejects privilege escalation", () => {
  assert.equal(
    validateCommercialClaims({
      plan: "community",
      features: ["read", "write", "execute"],
    }).ok,
    true,
  );
  assert.equal(
    validateCommercialClaims({
      plan: "community",
      features: ["read", "hosted_linking"],
    }).ok,
    false,
  );
  assert.equal(
    validateCommercialClaims({
      plan: "pro",
      features: [
        "read",
        "write",
        "execute",
        "hosted_linking",
        "extended_history",
      ],
    }).ok,
    true,
  );
  assert.equal(
    validateCommercialClaims({
      plan: "pro",
      features: ["read", "team_policy"],
    }).ok,
    false,
  );
  assert.equal(
    validateCommercialClaims({
      plan: "team",
      features: [
        "read",
        "write",
        "execute",
        "hosted_linking",
        "extended_history",
        "team_policy",
        "audit_export",
        "priority_support",
      ],
    }).ok,
    true,
  );
  assert.equal(
    validateCommercialClaims({
      plan: "team",
      features: ["read", "enterprise_identity"],
    }).ok,
    false,
  );
  assert.equal(
    validateCommercialClaims({
      plan: "business",
      features: [
        "read",
        "write",
        "execute",
        "enterprise_identity",
        "audit_export",
      ],
    }).ok,
    true,
  );
  assert.equal(
    validateCommercialClaims({
      features: ["read", "hosted_linking"],
    }).ok,
    false,
  );
});

test("enforces 14-day Pro trial bounds and non-destructive downgrade on expiry", () => {
  const validTrial = {
    plan: "pro",
    state: "ACTIVE",
    features: [
      "read",
      "write",
      "execute",
      "hosted_linking",
      "extended_history",
    ],
    limits: { concurrent_jobs: 4, devices: 5 },
    trial: {
      started_at: now - 86400,
      ends_at: now + 13 * 86400,
      converted: false,
    },
  };
  assert.equal(validateCommercialClaims(validTrial).ok, true);
  assert.equal(hasCommercialFeature(validTrial, "hosted_linking", now), true);

  const activeEval = evaluateEffectiveEntitlement(validTrial, now);
  assert.equal(activeEval.trialState, "ACTIVE_TRIAL");
  assert.equal(activeEval.effectivePlan, "pro");
  assert.equal(activeEval.preserveProjectData, true);

  const afterExpiry = now + 14 * 86400;
  const expiredEval = evaluateEffectiveEntitlement(validTrial, afterExpiry);
  assert.equal(expiredEval.trialState, "EXPIRED_TO_COMMUNITY");
  assert.equal(expiredEval.effectivePlan, "community");
  assert.deepEqual(expiredEval.effectiveFeatures, ["read", "write", "execute"]);
  assert.equal(expiredEval.effectiveLimits.concurrent_jobs, 1);
  assert.equal(expiredEval.effectiveLimits.devices, 1);
  assert.equal(expiredEval.preserveProjectData, true);
  assert.equal(
    hasCommercialFeature(validTrial, "hosted_linking", afterExpiry),
    false,
  );
  assert.equal(hasCommercialFeature(validTrial, "read", afterExpiry), true);

  assert.equal(
    validateCommercialClaims({
      ...validTrial,
      trial: {
        started_at: now,
        ends_at: now + MAX_TRIAL_DURATION_SECONDS + 1,
        converted: false,
      },
    }).ok,
    false,
  );
  assert.equal(
    validateCommercialClaims({
      ...validTrial,
      plan: "team",
    }).ok,
    false,
  );
});

test("converted trial retains Pro features and REVOKED denies all features", () => {
  const converted = {
    plan: "pro",
    state: "ACTIVE",
    features: ["read", "write", "execute", "hosted_linking"],
    limits: { concurrent_jobs: 4, devices: 5 },
    trial: {
      started_at: now - 40 * 86400,
      ends_at: now - 26 * 86400,
      converted: true,
    },
  };
  assert.equal(hasCommercialFeature(converted, "hosted_linking", now), true);
  assert.equal(
    evaluateEffectiveEntitlement(converted, now).trialState,
    "CONVERTED",
  );

  const revoked = { ...converted, state: "REVOKED" };
  assert.equal(hasCommercialFeature(revoked, "hosted_linking", now), false);
  assert.equal(hasCommercialFeature(revoked, "read", now), false);
});

test("verifyEntitlement validates Ed25519 signed commercial plan and trial tokens", () => {
  // Legacy token without plan/trial stays compatible
  const legacy = verifyEntitlement(signToken(), keys, binding, now);
  assert.equal(legacy.state, "ACTIVE");

  // Signed Pro trial token verifies and downgrades cleanly after expiry
  const proTrialToken = signToken({
    plan: "pro",
    features: [
      "read",
      "write",
      "execute",
      "hosted_linking",
      "extended_history",
    ],
    limits: { concurrent_jobs: 4, devices: 5 },
    trial: {
      started_at: now - 3600,
      ends_at: now + 13 * 86400,
      converted: false,
    },
  });
  const verifiedTrial = verifyEntitlement(proTrialToken, keys, binding, now);
  assert.equal(verifiedTrial.state, "ACTIVE");
  assert.equal(
    hasCommercialFeature(verifiedTrial, "hosted_linking", now),
    true,
  );
  assert.equal(
    hasCommercialFeature(verifiedTrial, "hosted_linking", now + 14 * 86400),
    false,
  );

  // Community token attempting privilege escalation fails closed
  const escalatedToken = signToken({
    plan: "community",
    features: ["read", "hosted_linking"],
  });
  assert.throws(
    () => verifyEntitlement(escalatedToken, keys, binding, now),
    (err) => err?.code === "LICENSE_INVALID",
  );

  // Trial exceeding 14 days fails closed
  const overlongTrialToken = signToken({
    plan: "pro",
    features: ["read", "hosted_linking"],
    trial: {
      started_at: now,
      ends_at: now + MAX_TRIAL_DURATION_SECONDS + 60,
      converted: false,
    },
  });
  assert.throws(
    () => verifyEntitlement(overlongTrialToken, keys, binding, now),
    (err) => err?.code === "LICENSE_INVALID",
  );

  // Signed REVOKED Pro token denies all features
  const revokedToken = signToken({
    plan: "pro",
    status: "REVOKED",
    features: ["read", "write", "execute", "hosted_linking"],
  });
  const verifiedRevoked = verifyEntitlement(revokedToken, keys, binding, now);
  assert.equal(verifiedRevoked.state, "REVOKED");
  assert.equal(
    hasCommercialFeature(verifiedRevoked, "hosted_linking", now),
    false,
  );
  assert.equal(hasCommercialFeature(verifiedRevoked, "read", now), false);
});
