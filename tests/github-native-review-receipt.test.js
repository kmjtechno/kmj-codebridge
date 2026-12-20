import test from "node:test";
import assert from "node:assert/strict";
import { createGitHubBridge } from "../src/github.js";

const repository = "kmjtechno/kmj-codebridge";
const number = 723;
const head = "a".repeat(40);
const pullUrl = `https://api.github.com/repos/${repository}/pulls/${number}`;

function fixture(t) {
  const credentialEnv = "CODEBRIDGE_SYNTHETIC_REVIEW_RECEIPT_TOKEN";
  const syntheticCredential = "r".repeat(40);
  process.env[credentialEnv] = syntheticCredential;
  t.after(() => delete process.env[credentialEnv]);
  const state = {
    receipt: {
      id: 99,
      state: "COMMENTED",
      commit_id: head,
      pull_request_url: pullUrl,
      html_url: `https://github.com/${repository}/pull/${number}#pullrequestreview-99`,
    },
    posts: [],
    repositoryReads: 0,
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const value = String(url);
    if (options.method === "GET" && value === pullUrl)
      return Response.json({ state: "open", head: { sha: head } });
    if (
      options.method === "GET" &&
      value === `https://api.github.com/repos/${repository}`
    ) {
      state.repositoryReads++;
      return Response.json({
        full_name: repository,
        private: false,
        permissions: { pull: true, push: true },
      });
    }
    assert.equal(options.method, "POST");
    assert.equal(value, pullUrl + "/reviews");
    state.posts.push(JSON.parse(options.body));
    return Response.json(state.receipt);
  });
  const dispatch = createGitHubBridge({
    apiBase: "https://api.github.com/",
    tokenEnv: credentialEnv,
    repositories: [repository],
    cacheSeconds: 60,
  });
  return {
    state,
    dispatch,
    doctor: () => dispatch("github_connection_doctor", { repository }),
    cachedRead: () => dispatch("github_repository", { repository }),
    review: (extra = {}) =>
      dispatch("github_review_pull_request", {
        repository,
        number,
        event: "COMMENT",
        body: "Synthetic local-only review fixture.",
        expectedHeadSha: head,
        ...extra,
      }),
    syntheticCredential,
  };
}

test("native review receipt binds exact repository, PR, requested state and commit", async (t) => {
  const f = fixture(t);
  const valid = { ...f.state.receipt };
  assert.equal((await f.doctor()).writeVerified, false);
  await f.cachedRead();
  for (const invalid of [
    { id: 99 },
    { ...valid, id: 0 },
    { ...valid, pull_request_url: pullUrl.replace("723", "724") },
    { ...valid, pull_request_url: pullUrl.replace(repository, "other/repo") },
    { ...valid, pull_request_url: pullUrl + "?extra=1" },
    { ...valid, pull_request_url: undefined },
    { ...valid, state: "APPROVED" },
    { ...valid, state: "CHANGES_REQUESTED" },
    { ...valid, state: "PENDING" },
    { ...valid, commit_id: "b".repeat(40) },
    { ...valid, commit_id: undefined },
    { ...valid, commit_id: [head] },
    { ...valid, commit_id: head + "\n" },
  ]) {
    f.state.receipt = invalid;
    await assert.rejects(f.review(), /GITHUB_WRITE_RECEIPT_UNVERIFIED/);
    const doctor = await f.doctor();
    assert.equal(doctor.writeVerified, false);
    assert.equal(doctor.lastNativeWrite, null);
    const reads = f.state.repositoryReads;
    await f.cachedRead();
    assert.equal(f.state.repositoryReads, reads);
  }
  f.state.receipt = valid;
  const accepted = await f.review();
  assert.equal(accepted.id, 99);
  assert.equal(accepted.state, "COMMENTED");
  assert.equal(accepted.commit_id, head);
  const confirmed = await f.doctor();
  assert.equal(confirmed.writeVerified, true);
  assert.deepEqual(confirmed.lastNativeWrite, {
    operation: "pull_request_review",
    evidence: "confirmed_native_mutation",
  });
  assert.ok(!JSON.stringify(confirmed).includes(f.syntheticCredential));
});

test("REQUEST_CHANGES requires its matching receipt and APPROVE remains unavailable", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    f.review({ event: "REQUEST_CHANGES" }),
    /GITHUB_WRITE_RECEIPT_UNVERIFIED/,
  );
  f.state.receipt.state = "CHANGES_REQUESTED";
  const accepted = await f.review({ event: "REQUEST_CHANGES" });
  assert.equal(accepted.state, "CHANGES_REQUESTED");
  assert.deepEqual(f.state.posts.at(-1), {
    body: "Synthetic local-only review fixture.",
    event: "REQUEST_CHANGES",
    commit_id: head,
  });
  const before = f.state.posts.length;
  await assert.rejects(f.review({ event: "APPROVE" }));
  assert.equal(f.state.posts.length, before);
});

test("unpinned comments still require a real commit and exact target receipt", async (t) => {
  const f = fixture(t);
  f.state.receipt.commit_id = null;
  await assert.rejects(
    f.review({ expectedHeadSha: undefined }),
    /GITHUB_WRITE_RECEIPT_UNVERIFIED/,
  );
  f.state.receipt.commit_id = "b".repeat(40);
  const accepted = await f.review({ expectedHeadSha: undefined });
  assert.equal(accepted.commit_id, "b".repeat(40));
  assert.equal(Object.hasOwn(f.state.posts.at(-1), "commit_id"), false);
});

test("a malformed later review receipt revokes an older confirmed-write witness", async (t) => {
  const f = fixture(t);
  await f.review();
  assert.equal((await f.doctor()).writeVerified, true);
  f.state.receipt = { id: 100 };
  await assert.rejects(f.review(), /GITHUB_WRITE_RECEIPT_UNVERIFIED/);
  const doctor = await f.doctor();
  assert.equal(doctor.writeVerified, false);
  assert.equal(doctor.lastNativeWrite, null);
});
