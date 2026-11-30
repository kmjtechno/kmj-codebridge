import test from "node:test";
import assert from "node:assert/strict";
import { acquireEliteArtifactEvidence } from "../scripts/production/elite-artifact-evidence-v3.mjs";
import { REQUIRED_RELEASE_CHECKS } from "../scripts/release-ci-gate.mjs";

const SOURCE = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const HEAD = "c".repeat(40);
const REPO = "kmjtechno/kmj-codebridge";
const NOW = 1760000000000;

function fixture() {
  const main = { ref: "refs/heads/main", object: { sha: SOURCE } };
  const pr = {
    number: 42,
    merged: true,
    base: { ref: "main", repo: { full_name: REPO } },
    head: { sha: HEAD },
    merge_commit_sha: SOURCE,
  };
  const protection = { enforce_admins: { enabled: true } };
  const reviews = [{ state: "APPROVED", commit_id: HEAD }];
  const checks = {
    total_count: REQUIRED_RELEASE_CHECKS.length,
    check_runs: REQUIRED_RELEASE_CHECKS.map((name) => ({
      name,
      head_sha: SOURCE,
      app: { slug: "github-actions" },
      status: "completed",
      conclusion: "success",
    })),
  };
  const ancestry = {
    status: "ahead",
    behind_by: 0,
    ahead_by: 10,
    merge_base_commit: { sha: PREVIOUS },
  };
  const replies = [
    main,
    protection,
    [pr],
    pr,
    reviews,
    checks,
    ancestry,
    structuredClone(main),
  ];
  const calls = [];
  const options = {
    expectedSha: SOURCE,
    previousRevision: PREVIOUS,
    token: "fixture-token-not-real",
    now: () => NOW,
    localAncestry: async ({ expectedSha, previousRevision }) => {
      assert.equal(expectedSha, SOURCE);
      assert.equal(previousRevision, PREVIOUS);
      return true;
    },
    request: async (url, init) => {
      assert.ok(url.startsWith("https://api.github.com/repos/" + REPO + "/"));
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      calls.push(url);
      const reply = replies[calls.length - 1];
      if (reply instanceof Response) return reply;
      return Response.json(reply);
    },
  };
  return { options, replies, calls };
}

test("V3 evidence resolves exact main PR and checks before rechecking main", async () => {
  const f = fixture();
  const evidence = await acquireEliteArtifactEvidence(f.options);
  assert.equal(evidence.mainSha, SOURCE);
  assert.equal(evidence.ancestorVerified, true);
  assert.equal(evidence.reviewEvidenceComplete, true);
  assert.equal(evidence.pullRequest.number, 42);
  assert.equal(f.calls.length, 8);
  assert.equal(f.calls[0], f.calls[7]);
  assert.ok(f.calls[5].includes("filter=all"));
  assert.ok(!JSON.stringify(evidence).includes(f.options.token));
});

test("V3 refuses main drift, mismatched source, ambiguous PR, CI red and ancestry", async () => {
  for (const change of [
    (r) => (r[0].object.sha = HEAD),
    (r) => r[2].push({ ...r[2][0], number: 43 }),
    (r) => (r[3].merged = false),
    (r) => (r[5].check_runs[0].conclusion = "failure"),
    (r) => (r[6].status = "diverged"),
    (r) => (r[6].ahead_by = 101),
    (r) => (r[7].object.sha = HEAD),
  ]) {
    const f = fixture();
    change(f.replies);
    await assert.rejects(
      acquireEliteArtifactEvidence(f.options),
      /V3_GITHUB_EVIDENCE_UNVERIFIED/,
    );
  }
});

test("V3 rejects pagination, missing authorization and malformed responses", async () => {
  for (const reply of [
    new Response("private upstream error", { status: 403 }),
    Response.json([], {
      headers: { link: '<https://example.invalid>; rel="next"' },
    }),
    Response.json({}),
  ]) {
    const f = fixture();
    f.replies[4] = reply;
    await assert.rejects(
      acquireEliteArtifactEvidence(f.options),
      /V3_GITHUB_EVIDENCE_UNVERIFIED/,
    );
  }
  const f = fixture();
  f.options.token = "";
  await assert.rejects(
    acquireEliteArtifactEvidence(f.options),
    /V3_GITHUB_EVIDENCE_UNVERIFIED/,
  );
  assert.equal(f.calls.length, 0);
});

test("V3 evidence cannot survive clock rollback or an expired acquisition", async () => {
  for (const next of [NOW - 1, NOW + 90001]) {
    const f = fixture();
    let count = 0;
    f.options.now = () => (count++ === 0 ? NOW : next);
    await assert.rejects(
      acquireEliteArtifactEvidence(f.options),
      /V3_GITHUB_EVIDENCE_UNVERIFIED/,
    );
  }
});

test("V3 refuses missing or negative independent local ancestry", async () => {
  for (const attestation of [false, null, {}, "true"]) {
    const f = fixture();
    f.options.localAncestry = async () => attestation;
    await assert.rejects(
      acquireEliteArtifactEvidence(f.options),
      /V3_GITHUB_EVIDENCE_UNVERIFIED/,
    );
    // Local denial happens before the final GitHub main re-read.
    assert.equal(f.calls.length, 7);
  }
});
