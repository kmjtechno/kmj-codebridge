import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  planOwnerStandingReview,
  verifyOwnerStandingReviewPolicy,
} from "../src/owner-standing-review-policy.js";

const NOW = 1790000000000;

function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const policy = {
    schema: "KMJ_OWNER_DOCS_REVIEW_POLICY_V1",
    policyId: "a".repeat(64),
    repositoryId: 42,
    repository: "kmjtechno/kmj-codebridge",
    baseRef: "main",
    reviewerId: 7,
    reviewerLogin: "review-agent",
    executorId: "b".repeat(64),
    issuedAt: NOW - 1000,
    expiresAt: NOW + 60000,
    allowedPaths: ["docs/guide.md"],
    maxChangedFiles: 1,
    maxPatchBytes: 4096,
    zeroAdditionalCost: true,
    privateSourceCloudTransfer: false,
  };
  const pr = {
    repositoryId: 42,
    repository: policy.repository,
    number: 1,
    state: "open",
    draft: false,
    head: "c".repeat(40),
    base: "d".repeat(40),
    baseRef: "main",
    author: "developer",
    authorId: 8,
    executor: "coding-agent",
    changedFiles: 1,
  };
  const evidence = {
    repository: pr.repository,
    number: pr.number,
    complete: true,
    head: pr.head,
    base: pr.base,
    observedAt: NOW,
    files: [{ path: "docs/guide.md", status: "modified" }],
    patch: "+A documentation correction.",
    branchRulesVerified: true,
    noRequiredOwnerForFiles: true,
    authoringProvenanceComplete: true,
    authoringAccountIds: [8, 9],
  };
  const identity = {
    accountId: 7,
    login: policy.reviewerLogin,
    verified: true,
    enrolled: true,
    repository: pr.repository,
    reviewEligible: true,
  };
  const execution = {
    executorId: policy.executorId,
    independentlyVerified: true,
    zeroAdditionalCostVerified: true,
    privateSourceCloudTransfer: false,
  };
  const enrollment = { ownerPublicKey: publicKey, enabled: true, now: NOW };
  const resign = () => {
    enrollment.raw = Buffer.from(JSON.stringify(policy));
    enrollment.signature = sign(null, enrollment.raw, privateKey);
  };
  resign();
  return {
    enrollment,
    observation: { pr, evidence, identity, execution },
    policy,
    resign,
  };
}

test("signed owner policy admits bounded independent review only", () => {
  const f = fixture();
  const policy = verifyOwnerStandingReviewPolicy(f.enrollment);
  assert.match(policy.digest, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(policy.allowedPaths));
  const result = planOwnerStandingReview(f);
  assert.equal(result.state, "READY_FOR_INDEPENDENT_DOCS_REVIEW");
  assert.equal(result.ciCanRemainPending, true);
  assert.equal(result.approvalSubmitted, false);
  assert.equal(result.mergeAuthorized, false);
  assert.equal(result.deploymentAuthorized, false);
});

test("kill switch, expired policy, wrong key and changed bytes fail closed", () => {
  for (const mutate of [
    (f) => (f.enrollment.enabled = false),
    (f) => (f.enrollment.now = f.policy.expiresAt),
    (f) =>
      (f.enrollment.ownerPublicKey = generateKeyPairSync("ed25519").publicKey),
    (f) => (f.enrollment.raw = Buffer.from("{}")),
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal(
      planOwnerStandingReview(f).state,
      "OWNER_STANDING_POLICY_UNVERIFIED",
    );
  }
});

test("signed policy cannot widen to executable paths, paid review or cloud", () => {
  for (const mutate of [
    (p) => (p.allowedPaths = ["src/gateway.js"]),
    (p) => (p.zeroAdditionalCost = false),
    (p) => (p.privateSourceCloudTransfer = true),
    (p) => (p.expiresAt = NOW + 31 * 86400000),
    (p) => (p.extra = true),
  ]) {
    const f = fixture();
    mutate(f.policy);
    f.resign();
    assert.equal(
      planOwnerStandingReview(f).state,
      "OWNER_STANDING_POLICY_UNVERIFIED",
    );
  }
});

test("stable reviewer identity, provenance and executor scope are mandatory", () => {
  for (const mutate of [
    (o) => (o.pr.repositoryId = 43),
    (o) => (o.identity.accountId = 8),
    (o) => (o.identity.reviewEligible = false),
    (o) => o.evidence.authoringAccountIds.push(7),
    (o) => (o.evidence.authoringProvenanceComplete = false),
    (o) => (o.execution.independentlyVerified = false),
    (o) => (o.execution.zeroAdditionalCostVerified = false),
  ]) {
    const f = fixture();
    mutate(f.observation);
    assert.equal(
      planOwnerStandingReview(f).state,
      "OWNER_STANDING_IDENTITY_OR_SCOPE_UNVERIFIED",
    );
  }
});

test("unapproved path, duplicated files and oversized diff remain blocked", () => {
  for (const mutate of [
    (e) => (e.files[0].path = "docs/other.md"),
    (e) => e.files.push(e.files[0]),
    (e) => (e.patch = "x".repeat(4097)),
  ]) {
    const f = fixture();
    mutate(f.observation.evidence);
    assert.equal(
      planOwnerStandingReview(f).state,
      "OWNER_STANDING_CHANGE_OUTSIDE_POLICY",
    );
  }
});

test("existing exact diff and CODEOWNER gates still apply", () => {
  const f = fixture();
  f.observation.evidence.noRequiredOwnerForFiles = false;
  assert.equal(planOwnerStandingReview(f).state, "OWNER_REVIEW_REQUIRED");
  f.observation.evidence.noRequiredOwnerForFiles = true;
  f.observation.evidence.head = "e".repeat(40);
  assert.equal(planOwnerStandingReview(f).state, "EXACT_DIFF_UNVERIFIED");
});
