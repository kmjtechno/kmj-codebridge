import test from "node:test";
import assert from "node:assert/strict";
import {
  prepareDecision,
  runFixedPrepareStep,
} from "../src/main-platform-fixed-prepare.js";

function fixture() {
  const now = 1_800_000_000_000;
  const candidateSha = "a".repeat(40);
  const old = "b".repeat(40);
  const expectedLiveRelease = "platform-" + "c".repeat(12);
  const request = { candidateSha, expectedLiveRelease };
  const evidence = {
    observedAt: now,
    mainSha: candidateSha,
    stagingApprovedSha: candidateSha,
    exactCi: "pass",
    independentReview: "pass",
    ownerPolicy: "pass",
    production: {
      currentRelease: expectedLiveRelease,
      nginxActive: true,
      phpFpmActive: true,
    },
    staging: {
      currentSha: old,
      approvedSha: candidateSha,
      expectedCurrentSha: old,
      expectedProductionRelease: expectedLiveRelease,
      currentProductionRelease: expectedLiveRelease,
      productionUnchanged: true,
      unitInstalled: true,
      ready: true,
      blockers: [],
      stagingPolicyContract: "approval-gated-digests-v2",
    },
  };
  const calls = [];
  const trusted = {
    now: () => now,
    authorize: async () => true,
    readEvidence: async () => structuredClone(evidence),
    reserve: async (v) => {
      calls.push(["reserve", v]);
      return true;
    },
    deployApprovedStaging: async (v, reservation) => {
      calls.push(["deploy", v, reservation]);
      return { accepted: true };
    },
  };
  return { now, request, evidence, calls, trusted };
}

test("source drift blocks", () => {
  const f = fixture();
  f.evidence.stagingApprovedSha = "d".repeat(40);
  assert.equal(
    prepareDecision(f.request, f.evidence, f.now).reason,
    "PROTECTED_SOURCE_REF_MISMATCH",
  );
});

test("no protected approval or CI bypass", () => {
  const f = fixture();
  for (const k of ["exactCi", "independentReview", "ownerPolicy"]) {
    const e = structuredClone(f.evidence);
    e[k] = "unknown";
    assert.equal(
      prepareDecision(f.request, e, f.now).reason,
      "PROTECTED_SOURCE_ADMISSION_REQUIRED",
    );
  }
});

test("stale evidence blocked", () => {
  const f = fixture();
  assert.equal(
    prepareDecision(f.request, f.evidence, f.now + 60001).reason,
    "EVIDENCE_STALE_OR_UNKNOWN",
  );
});

test("live predecessor drift blocked", () => {
  const f = fixture();
  f.evidence.production.currentRelease = "platform-" + "e".repeat(12);
  assert.equal(
    prepareDecision(f.request, f.evidence, f.now).reason,
    "LIVE_PREDECESSOR_OR_HEALTH_MISMATCH",
  );
});

test("stage baseline drift blocked", () => {
  const f = fixture();
  f.evidence.staging.expectedCurrentSha = "d".repeat(40);
  assert.equal(
    prepareDecision(f.request, f.evidence, f.now).reason,
    "FIXED_STAGING_ADMISSION_REQUIRED",
  );
});

test("already staged is not admission", async () => {
  const f = fixture();
  f.evidence.staging.currentSha = f.request.candidateSha;
  const a = await runFixedPrepareStep(f.request, f.trusted);
  assert.equal(a.state, "STAGED_NOT_ADMITTED");
  assert.deepEqual(f.calls, []);
});

test("arbitrary input refused", () => {
  const f = fixture();
  assert.equal(
    prepareDecision({ ...f.request, command: "anything" }, f.evidence, f.now)
      .reason,
    "INVALID_EXACT_REQUEST",
  );
});

test("unauthorized cannot read or dispatch", async () => {
  const f = fixture();
  f.trusted.authorize = async () => false;
  f.trusted.readEvidence = async () => {
    throw Error("unexpected read");
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).reason,
    "OWNER_SCOPE_REQUIRED",
  );
  assert.deepEqual(f.calls, []);
});

test("durable duplicate fence prevents dispatch", async () => {
  const f = fixture();
  f.trusted.reserve = async () => false;
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).reason,
    "DURABLE_FENCE_UNAVAILABLE_OR_ALREADY_RESERVED",
  );
  assert.deepEqual(f.calls, []);
});

test("drift after fence never dispatches", async () => {
  const f = fixture();
  f.trusted.reserve = async () => {
    f.evidence.mainSha = "d".repeat(40);
    return true;
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).state,
    "FENCED_RECONCILE_REQUIRED",
  );
  assert.deepEqual(f.calls, []);
});

test("accepted staging only, exact fixed args", async () => {
  const f = fixture();
  const a = await runFixedPrepareStep(f.request, f.trusted);
  assert.deepEqual(a, {
    state: "STAGING_REQUEST_ACCEPTED",
    reason: "INDEPENDENT_STAGING_READBACK_REQUIRED",
    activation: "NOT_ATTEMPTED",
    approvalMutation: "NONE",
  });
  assert.deepEqual(f.calls[1], [
    "deploy",
    {
      approvedSha: f.request.candidateSha,
      expectedCurrentSha: f.evidence.staging.currentSha,
      confirmation: "DEPLOY_APPROVED_STAGING_RELEASE",
    },
    f.calls[0][1],
  ]);
  assert.equal(
    f.calls[0][1].expectedLiveRelease,
    f.request.expectedLiveRelease,
  );
});

test("unknown outcome retains reconciliation requirement", async () => {
  const f = fixture();
  f.trusted.deployApprovedStaging = async () => {
    throw Error("timeout");
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).state,
    "FENCED_RECONCILE_REQUIRED",
  );
  assert.equal(f.calls.length, 1);
});

test("false ack cannot claim deployed", async () => {
  const f = fixture();
  f.trusted.deployApprovedStaging = async () => ({ accepted: false });
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).reason,
    "STAGING_ACK_UNVERIFIED",
  );
});

test("authorization revoked after fence blocks", async () => {
  const f = fixture();
  f.trusted.reserve = async () => {
    f.trusted.authorize = async () => false;
    return true;
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).reason,
    "OWNER_SCOPE_CHANGED",
  );
  assert.deepEqual(f.calls, []);
});

test("unknown reservation outcome must be reconciled", async () => {
  const f = fixture();
  f.trusted.reserve = async () => {
    throw Error("receipt lost");
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).reason,
    "FENCE_OUTCOME_UNKNOWN",
  );
  assert.deepEqual(f.calls, []);
});

test("request mutation cannot change the pinned target", async () => {
  const f = fixture();
  const original = f.request.candidateSha;
  f.trusted.authorize = async () => {
    f.request.candidateSha = "d".repeat(40);
    return true;
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).state,
    "STAGING_REQUEST_ACCEPTED",
  );
  assert.equal(f.calls[1][1].approvedSha, original);
});

test("evidence read failure is redacted and blocked", async () => {
  const f = fixture();
  f.trusted.readEvidence = async () => {
    throw Error("private failure");
  };
  assert.equal(
    (await runFixedPrepareStep(f.request, f.trusted)).reason,
    "PREPARE_EVIDENCE_UNAVAILABLE",
  );
  assert.deepEqual(f.calls, []);
});

test("staging approval must bind the same production predecessor", async () => {
  for (const field of [
    "expectedProductionRelease",
    "currentProductionRelease",
  ]) {
    const f = fixture();
    f.evidence.staging[field] = "platform-" + "d".repeat(12);
    assert.equal(
      (await runFixedPrepareStep(f.request, f.trusted)).reason,
      "FIXED_STAGING_ADMISSION_REQUIRED",
    );
    assert.deepEqual(f.calls, []);
  }
});
