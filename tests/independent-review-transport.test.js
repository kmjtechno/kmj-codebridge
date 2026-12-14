import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createIndependentReviewTransport } from "../src/independent-review-transport.js";

const NOW = 1790000000000;
const HEAD = "c".repeat(40);
const BASE = "d".repeat(40);
const ORIGIN = "https://api.github.com";
const REPO = "/repos/kmjtechno/kmj-codebridge";
const PR = REPO + "/pulls/1";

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
  const raw = Buffer.from(JSON.stringify(policy));
  const enrollment = {
    raw,
    signature: sign(null, raw, privateKey),
    ownerPublicKey: publicKey,
    enabled: true,
    now: NOW,
  };
  const input = {
    repositoryId: 42,
    number: 1,
    reviewerId: 7,
    commitId: HEAD,
    event: "APPROVE",
    outputDigest: "f".repeat(64),
    transactionId: createHash("sha256")
      .update(JSON.stringify([42, 1, 7, HEAD]))
      .digest("hex"),
  };
  const user = { id: 7, login: "review-agent", type: "User" };
  const pr = {
    number: 1,
    state: "open",
    draft: false,
    user: { id: 8 },
    head: { sha: HEAD },
    base: { sha: BASE, ref: "main", repo: { id: 42 } },
  };
  const repo = {
    id: 42,
    full_name: policy.repository,
    default_branch: "main",
    archived: false,
    disabled: false,
    permissions: { push: true },
  };
  const permission = { permission: "write", user };
  let row;
  let mode;
  const calls = [];
  const adapter = createIndependentReviewTransport({
    enrollment: () => enrollment,
    credential: () =>
      "fixture_" + (mode === "credential-drift" ? "y" : "x").repeat(32),
    authorize: async (binding) => ({
      ...binding,
      authorized: mode !== "denied",
      journalReserved: mode !== "no-journal",
    }),
    request: async (url, options) => {
      assert.ok(url.startsWith(ORIGIN + "/"));
      assert.equal(options.redirect, "error");
      calls.push([url, options.method]);
      const route = url.slice(ORIGIN.length);
      if (route === "/user") return Response.json(user);
      if (route === REPO) return Response.json(repo);
      if (route === REPO + "/collaborators/review-agent/permission")
        return Response.json(permission);
      if (route === PR) return Response.json(pr);
      if (route === PR + "/reviews" && options.method === "POST") {
        const body = JSON.parse(options.body);
        assert.equal(body.event, "APPROVE");
        assert.equal(body.commit_id, HEAD);
        row = {
          id: 12,
          user,
          commit_id: body.commit_id,
          state: "APPROVED",
          pull_request_url: ORIGIN + PR,
          body: body.body,
        };
        if (mode === "uncertain") throw Error("lost reply");
        return Response.json(row);
      }
      if (route === PR + "/reviews/12") {
        return Response.json(
          mode === "bad-receipt" ? { ...row, commit_id: BASE } : row,
        );
      }
      assert.fail("unexpected route");
    },
  });
  return {
    adapter,
    input,
    user,
    pr,
    permission,
    enrollment,
    calls,
    setMode(value) {
      mode = value;
    },
  };
}

test("dedicated credential, exact approval and separate GET readback", async () => {
  const f = fixture();
  assert.equal((await f.adapter.inspect(1)).reviewerId, 7);
  assert.deepEqual(await f.adapter.submit(f.input), { reviewId: 12 });
  assert.deepEqual(await f.adapter.readback(12), {
    reviewId: 12,
    repositoryId: 42,
    number: 1,
    reviewerId: 7,
    commit: HEAD,
    state: "APPROVED",
  });
  await assert.rejects(f.adapter.submit(f.input), /NO_REPLAY/);
  assert.equal(f.calls.filter((c) => c[1] === "POST").length, 1);
});

test("self review, wrong identity, eligibility, head and revoked policy block", async () => {
  for (const mutate of [
    (f) => (f.pr.user.id = 7),
    (f) => (f.user.id = 9),
    (f) => (f.permission.permission = "read"),
    (f) => (f.pr.head.sha = BASE),
    (f) => (f.enrollment.enabled = false),
    (f) => f.setMode("denied"),
    (f) => f.setMode("no-journal"),
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.adapter.submit(f.input));
    assert.equal(f.calls.filter((c) => c[1] === "POST").length, 0);
  }
});

test("uncertain POST is never replayed", async () => {
  const f = fixture();
  f.setMode("uncertain");
  await assert.rejects(f.adapter.submit(f.input), /WRITE_UNCERTAIN/);
  await assert.rejects(f.adapter.submit(f.input), /BUSY/);
  assert.equal(f.calls.filter((c) => c[1] === "POST").length, 1);
});

test("mismatched independent readback cannot complete transaction", async () => {
  const f = fixture();
  await f.adapter.submit(f.input);
  f.setMode("bad-receipt");
  await assert.rejects(f.adapter.readback(12), /RECEIPT/);
  await assert.rejects(f.adapter.submit(f.input), /BUSY/);
  assert.equal(f.calls.filter((c) => c[1] === "POST").length, 1);
});

test("credential changes after identity verification cannot reach approval", async () => {
  const f = fixture();
  await f.adapter.inspect(1);
  f.setMode("credential-drift");
  await assert.rejects(f.adapter.submit(f.input));
  assert.equal(f.calls.filter((c) => c[1] === "POST").length, 0);
});
