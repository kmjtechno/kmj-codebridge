import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { makeSignedRelease } from "../scripts/production/owner-auto-sign-stable-v2.mjs";
import { REQUIRED_RELEASE_CHECKS } from "../scripts/release-ci-gate.mjs";
import {
  assessEliteArtifactPublication,
  evaluateArtifactSourceAdmission,
  evaluateArtifactPublication,
} from "../scripts/production/elite-artifact-publication-v3.mjs";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const REPO = "kmjtechno/kmj-codebridge";
const SOURCE = "a".repeat(40);
const OLD = "b".repeat(40);
const HEAD = "c".repeat(40);
const mergedAt = new Date(NOW - 30000).toISOString();

function fixture() {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ type: "spki", format: "pem" });
  const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" });
  const expectedSpki = createHash("sha256")
    .update(pair.publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  const archive = Buffer.alloc(2048, 7);
  const sign = (revision, sequence, publishedAt) => {
    const signed = makeSignedRelease({
      revision,
      version: "0.3.2",
      sequence,
      archive,
      publicKey,
      privateKey,
      publishedAt,
      expectedSpki,
    });
    return {
      manifest: signed.manifestBytes,
      signature: signed.signatureBytes.toString("utf8"),
      archive,
    };
  };
  const evidence = {
    policy: {
      schema: 3,
      mode: "reviewed-source-artifact-only",
      repository: REPO,
      enabled: true,
      approvedAt: NOW - 86400000,
      expiresAt: NOW + 86400000,
      maxSequence: 100,
      reviewers: ["owner-reviewer"],
    },
    snapshot: {
      repository: REPO,
      observedAt: NOW - 1000,
      mainSha: SOURCE,
      previousRevision: OLD,
      ancestorVerified: true,
      reviewEvidenceComplete: true,
      protection: {
        required_pull_request_reviews: { required_approving_review_count: 1 },
        enforce_admins: { enabled: true },
        required_status_checks: {
          strict: true,
          contexts: [...REQUIRED_RELEASE_CHECKS],
          checks: REQUIRED_RELEASE_CHECKS.map((context) => ({
            context,
            app_id: 15368,
          })),
        },
      },
      pullRequest: {
        merged: true,
        base: { ref: "main", repo: { full_name: REPO } },
        head: { sha: HEAD },
        merge_commit_sha: SOURCE,
        merged_at: mergedAt,
        user: { login: "author" },
      },
      reviews: [
        {
          id: 1,
          user: { login: "owner-reviewer" },
          state: "APPROVED",
          commit_id: HEAD,
          submitted_at: new Date(NOW - 60000).toISOString(),
        },
      ],
      checks: {
        total_count: REQUIRED_RELEASE_CHECKS.length,
        check_runs: REQUIRED_RELEASE_CHECKS.map((name) => ({
          name,
          head_sha: SOURCE,
          app: { slug: "github-actions", id: 15368 },
          status: "completed",
          conclusion: "success",
        })),
      },
    },
    previous: sign(OLD, 51, new Date(NOW - 86400000).toISOString()),
    candidate: sign(SOURCE, 52, new Date(NOW - 10000).toISOString()),
    publicKey,
  };
  return {
    evidence,
    sign,
    assess: () =>
      evaluateArtifactPublication(evidence, { now: NOW, expectedSpki }),
  };
}

test("V3 admits only the exact reviewed source and immutable signed bytes", () => {
  const f = fixture();
  const r = f.assess();
  assert.equal(r.ready, true);
  assert.equal(r.revision, SOURCE);
  assert.equal(r.sequence, 52);
  assert.equal(r.sourceReviewVerified, true);
  assert.equal(r.publicationAttempted, false);
  assert.equal(r.deploymentAttempted, false);
  assert.equal(assessEliteArtifactPublication(f.evidence).ready, false);
});

test("V3 pre-key admission verifies source without accessing signed bytes or keys", () => {
  const f = fixture();
  const evidence = {
    policy: f.evidence.policy,
    snapshot: f.evidence.snapshot,
    get candidate() {
      throw Error("candidate must not be read before signing");
    },
    get privateKey() {
      throw Error("private key must remain unread");
    },
  };
  assert.deepEqual(evaluateArtifactSourceAdmission(evidence, { now: NOW }), {
    ready: true,
    reason: "SOURCE_ADMISSION_PASS",
    revision: SOURCE,
  });
  f.evidence.snapshot.reviews[0].commit_id = OLD;
  const denied = evaluateArtifactSourceAdmission(evidence, { now: NOW });
  assert.equal(denied.reason, "V3_INDEPENDENT_REVIEW_REQUIRED");
  assert.deepEqual(f.assess(), denied);
});

test("V3 denies expired, disabled, oversized or exhausted owner policy", () => {
  for (const edit of [
    (p) => (p.expiresAt = NOW),
    (p) => (p.enabled = false),
    (p) => (p.expiresAt = NOW + 31 * 86400000),
    (p) => (p.maxSequence = 51),
    (p) => (p.reviewers = ["owner-reviewer", "OWNER-REVIEWER"]),
  ]) {
    const f = fixture();
    edit(f.evidence.policy);
    assert.equal(f.assess().ready, false);
  }
});

test("V3 refuses stale, incomplete or mismatched source evidence", () => {
  for (const edit of [
    (s) => (s.observedAt = NOW - 120001),
    (s) => (s.mainSha = OLD),
    (s) => (s.ancestorVerified = false),
    (s) => (s.reviewEvidenceComplete = false),
    (s) => (s.pullRequest.merged = false),
    (s) => (s.pullRequest.base.ref = "staging"),
    (s) => (s.protection.enforce_admins.enabled = false),
    (s) => (s.protection.required_status_checks.strict = false),
  ]) {
    const f = fixture();
    edit(f.evidence.snapshot);
    assert.equal(f.assess().ready, false);
  }
});

test("V3 preserves independent exact-head review and handles revocation", () => {
  for (const edit of [
    (s) => (s.reviews[0].commit_id = OLD),
    (s) => (s.pullRequest.user.login = "owner-reviewer"),
    (s) => (s.reviews[0].user.login = "unknown"),
    (s) => (s.reviews[0].state = "DISMISSED"),
    (s) =>
      s.reviews.push({
        ...s.reviews[0],
        id: 2,
        state: "CHANGES_REQUESTED",
        submitted_at: new Date(NOW - 2000).toISOString(),
      }),
  ]) {
    const f = fixture();
    edit(f.evidence.snapshot);
    assert.equal(f.assess().ready, false);
  }
});

test("V3 rejects red, pending, wrong-app and truncated exact CI", () => {
  for (const edit of [
    (c) => (c.check_runs[0].conclusion = "failure"),
    (c) => (c.check_runs[0].status = "in_progress"),
    (c) => (c.check_runs[0].app.slug = "other"),
    (c) => (c.check_runs[0].head_sha = HEAD),
    (c) => c.check_runs.pop(),
  ]) {
    const f = fixture();
    edit(f.evidence.snapshot.checks);
    assert.equal(f.assess().ready, false);
  }
});

test("V3 rejects replay, skipped sequence, wrong key and tampered archive", () => {
  for (const edit of [
    (f) => (f.evidence.candidate = f.evidence.previous),
    (f) => (f.evidence.candidate = f.sign(SOURCE, 53, mergedAt)),
    (f) => (f.evidence.candidate = f.sign(HEAD, 52, mergedAt)),
    (f) => (f.evidence.candidate.signature = "A".repeat(86) + "\n"),
    (f) => (f.evidence.candidate.archive = Buffer.alloc(2048, 8)),
    (f) => (f.evidence.candidate.manifest = Buffer.from("{}")),
    (f) => (f.evidence.publicKey = fixture().evidence.publicKey),
  ]) {
    const f = fixture();
    edit(f);
    assert.equal(f.assess().ready, false);
  }
});

test("V3 rejects missing live protection contexts and wrong app identity", () => {
  for (const edit of [
    (s) => s.protection.required_status_checks.contexts.push("new-required"),
    (s) =>
      s.protection.required_status_checks.checks.push({
        context: "new-required",
        app_id: 15368,
      }),
    (s) => (s.protection.required_status_checks.checks[0].app_id = 999),
    (s) => {
      s.protection.required_status_checks.contexts = [];
      s.protection.required_status_checks.checks = [];
    },
    (s) => delete s.protection.required_status_checks.contexts,
  ]) {
    const f = fixture();
    edit(f.evidence.snapshot);
    assert.equal(f.assess().reason, "V3_PROTECTED_CHECKS_UNVERIFIED");
  }
});

test("V3 accepts an extra required check only with matching successful exact evidence", () => {
  const f = fixture();
  const s = f.evidence.snapshot;
  s.protection.required_status_checks.contexts.push("new-required");
  s.protection.required_status_checks.checks.push({
    context: "new-required",
    app_id: 15368,
  });
  s.checks.check_runs.push({
    ...s.checks.check_runs[0],
    name: "new-required",
  });
  s.checks.total_count++;
  assert.equal(f.assess().ready, true);
  s.checks.check_runs.at(-1).head_sha = HEAD;
  assert.equal(f.assess().ready, false);
});
