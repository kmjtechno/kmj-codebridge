import test from "node:test";
import assert from "node:assert/strict";
import { acquireEliteArtifactEvidence } from "../scripts/production/elite-artifact-evidence-v3.mjs";
import { REQUIRED_RELEASE_CHECKS } from "../scripts/release-ci-gate.mjs";

const SOURCE = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const HEAD = "c".repeat(40);
const REPO = "kmjtechno/kmj-codebridge";
const NOW = 1760000000000;

function compareCommits(count) {
  return [
    ...Array.from({ length: count - 1 }, (_, i) => ({
      sha: (i + 1).toString(16).padStart(40, "0"),
    })),
    { sha: SOURCE },
  ];
}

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
    total_commits: 10,
    base_commit: { sha: PREVIOUS },
    merge_base_commit: { sha: PREVIOUS },
    commits: compareCommits(10),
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
    localAncestry: async ({
      expectedSha,
      previousRevision,
      expectedCommitShas,
    }) => {
      assert.equal(expectedSha, SOURCE);
      assert.equal(previousRevision, PREVIOUS);
      assert.equal(expectedCommitShas.at(-1), SOURCE);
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
    (r) => (r[6].ahead_by = 513),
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

function paginatedFixture(count = 157) {
  const f = fixture();
  const all = compareCommits(count);
  const first = {
    ...f.replies[6],
    ahead_by: count,
    total_commits: count,
    commits: all.slice(0, 100),
  };
  const second = { ...first, commits: all.slice(100) };
  f.replies.splice(
    6,
    1,
    Response.json(first, {
      headers: { link: '<https://example.invalid/not-followed>; rel="next"' },
    }),
    second,
  );
  return { ...f, all, first, second };
}

test("V3 independently proves all 157 commits over fixed compare pages", async () => {
  const f = paginatedFixture();
  f.options.localAncestry = async ({ expectedCommitShas }) => {
    assert.deepEqual(
      expectedCommitShas,
      f.all.map(({ sha }) => sha),
    );
    return true;
  };
  const evidence = await acquireEliteArtifactEvidence(f.options);
  assert.equal(evidence.ancestorVerified, true);
  assert.ok(f.calls[6].endsWith("per_page=100&page=1"));
  assert.ok(f.calls[7].endsWith("per_page=100&page=2"));
  assert.equal(f.calls.length, 9);
});

test("V3 fails closed on incomplete, duplicate, changed or excessive compare pages", async () => {
  for (const change of [
    (f) => (f.replies[6] = Response.json(f.first)),
    (f) => f.second.commits.pop(),
    (f) => (f.second.commits[0] = f.first.commits[0]),
    (f) => (f.second.total_commits = 158),
    (f) => (f.second.base_commit.sha = HEAD),
    (f) =>
      (f.replies[7] = Response.json(f.second, {
        headers: { link: '<https://example.invalid>; rel="next"' },
      })),
    (f) => {
      f.replies[6] = Response.json({
        ...f.first,
        ahead_by: 513,
        total_commits: 513,
      });
    },
  ]) {
    const f = paginatedFixture();
    change(f);
    await assert.rejects(
      acquireEliteArtifactEvidence(f.options),
      /V3_GITHUB_EVIDENCE_UNVERIFIED/,
    );
  }
});
