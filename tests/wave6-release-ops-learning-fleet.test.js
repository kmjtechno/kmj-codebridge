import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  MANDATORY_ACCEPTANCE_LABELS,
  REQUIRED_FLEET_PROJECTS,
  evaluateFleetSyncAndAcceptance,
  evaluateHarnessLessonCandidate,
} from "../src/harness-learning-and-fleet-sync.js";
import {
  RELEASE_STAGES,
  evaluateUniversalReleasePipeline,
  verifyScopedOwnerOperation,
} from "../src/universal-release-and-owner-ops.js";

const NOW_MS = Date.parse("2026-12-19T12:00:00Z");
const SHA_NEW = "a".repeat(40);
const SHA_OLD = "b".repeat(40);

function makeAllStages(verifiedAt = "2026-12-19T11:30:00Z") {
  const stages = {};
  for (const stage of RELEASE_STAGES) {
    stages[stage] = { passed: true, verifiedAt };
  }
  return stages;
}

test("Universal release enforces 10 stages, ELITE authority, and dedup", () => {
  const ok = evaluateUniversalReleasePipeline({
    project: "kmj-codebridge",
    targetHost: "kmj-elite",
    commitSha: SHA_NEW,
    liveCommitSha: SHA_OLD,
    stages: makeAllStages(),
    releaseKey: "rel-151",
    seenReleaseKeys: ["rel-150"],
    nowMs: NOW_MS,
  });
  assert.equal(ok.eligible, true);
  assert.deepEqual(ok.blockers, []);

  const wrongHost = evaluateUniversalReleasePipeline({
    project: "kmj-main-platform",
    targetHost: "google-vps",
    commitSha: SHA_NEW,
    liveCommitSha: SHA_NEW,
    stages: makeAllStages(),
    nowMs: NOW_MS,
  });
  assert.equal(wrongHost.eligible, false);
  assert.ok(wrongHost.blockers.includes("DEPLOYMENT_HOST_POLICY_VIOLATION"));
  assert.ok(wrongHost.blockers.includes("DUPLICATE_RELEASE_ALREADY_LIVE"));
});

test("Scoped owner ops rejects cross-project, root, and bad signatures", () => {
  const base = {
    action: "refresh-receipts",
    expiresAt: "2027-01-01T00:00:00Z",
    operationId: "op-1",
    project: "kmj-codebridge",
    scope: "release",
  };
  const payload = JSON.stringify(base);
  const manifestSha256 = crypto
    .createHash("sha256")
    .update(payload)
    .digest("hex");

  const ok = verifyScopedOwnerOperation(
    { ...base, manifestSha256, signature: `sig:${manifestSha256}` },
    {
      expectedProject: "kmj-codebridge",
      verifySignature: (raw, sig) =>
        sig === `sig:${crypto.createHash("sha256").update(raw).digest("hex")}`,
      nowMs: NOW_MS,
    },
  );
  assert.equal(ok.authorized, true);
  assert.equal(ok.receiptSha256, manifestSha256);

  const bad = verifyScopedOwnerOperation(
    { ...base, manifestSha256, signature: "bad", unrestrictedRoot: true },
    {
      expectedProject: "kmj-main-platform",
      verifySignature: () => false,
      nowMs: NOW_MS,
    },
  );
  assert.equal(bad.authorized, false);
  assert.ok(bad.blockers.includes("CROSS_PROJECT_ACCESS_DENIED"));
  assert.ok(bad.blockers.includes("SECURITY_BYPASS_FORBIDDEN"));
  assert.ok(bad.blockers.includes("OWNER_SIGNATURE_UNVERIFIED"));
});

test("Harness learning adopts only zero-cost verified improvements", () => {
  const adopt = evaluateHarnessLessonCandidate({
    rootCauseCode: "PRETTIER_CI_DRIFT",
    baseline: { passed: false, score: 0, elapsedMs: 5000, costUsd: 0 },
    candidate: { passed: true, score: 100, elapsedMs: 3000, costUsd: 0 },
  });
  assert.equal(adopt.adopt, true);

  const paid = evaluateHarnessLessonCandidate({
    rootCauseCode: "PRETTIER_CI_DRIFT",
    baseline: { passed: false, score: 0, elapsedMs: 5000, costUsd: 0 },
    candidate: { passed: true, score: 100, elapsedMs: 1000, costUsd: 0.05 },
  });
  assert.equal(paid.adopt, false);
  assert.equal(paid.reason, "PAID_PROVIDER_FORBIDDEN");
});

test("Fleet acceptance fails closed unless all projects pass", () => {
  const allLabels = {};
  for (const label of MANDATORY_ACCEPTANCE_LABELS) {
    allLabels[label] = { verifiedRuntime: true, passed: true };
  }
  const allNodes = REQUIRED_FLEET_PROJECTS.map((project, idx) => ({
    device: `node-${idx}`,
    project,
    online: true,
    runningRevision: SHA_NEW,
  }));

  const pass = evaluateFleetSyncAndAcceptance({
    targetSignedRevision: SHA_NEW,
    fleetNodes: allNodes,
    labelEvidence: allLabels,
    additionalCostUsd: 0,
    securityBypassUsed: false,
  });
  assert.equal(pass.FULL_DEVELOPMENT_READY, "TRUE");
  assert.equal(pass.ADDITIONAL_COST, "ZERO");
  assert.equal(pass.SECURITY_BYPASS, "NO");

  const incomplete = evaluateFleetSyncAndAcceptance({
    targetSignedRevision: SHA_NEW,
    fleetNodes: allNodes.slice(0, 2),
    labelEvidence: {
      WINDOWS_SIGNED_UPDATE: { verifiedRuntime: false, passed: true },
    },
  });
  assert.equal(incomplete.FULL_DEVELOPMENT_READY, "FALSE");
  assert.equal(incomplete.scorecard.WINDOWS_SIGNED_UPDATE, "BLOCKED");
  assert.ok(incomplete.missingProjects.length > 0);
});
