import test from "node:test";
import assert from "node:assert/strict";
import { createGitHubBridge, githubDefinitions } from "../src/github.js";

const repository = "kmjtechno/kmj-codebridge";
const head = "a".repeat(40);
const json = (data, status = 200) => Response.json(data, { status });

function bridge(t, extra = {}) {
  const credentialEnv = ["CODEBRIDGE_TEST_PARITY", "TOKEN"].join("_");
  process.env[credentialEnv] = "k".repeat(40);
  t.after(() => delete process.env[credentialEnv]);
  return createGitHubBridge({
    apiBase: "https://api.github.com/",
    tokenEnv: credentialEnv,
    repositories: [repository],
    cacheSeconds: 30,
    ...extra,
  });
}

function mockFetch(t, handler) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const call = {
      url: String(url).replace("https://api.github.com/repos/", ""),
      method: options.method,
      body: options.body ? JSON.parse(options.body) : undefined,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

test("new tools are registered with the right access class", () => {
  for (const name of ["github_pull_request_reviews", "github_commits"])
    assert.equal(githubDefinitions[name].access, "read");
  for (const name of [
    "github_update_pull_request",
    "github_review_pull_request",
    "github_reply_review_comment",
  ])
    assert.equal(githubDefinitions[name].access, "write");
});

test("pull-request reviews and inline comments are bounded and redacted", async (t) => {
  mockFetch(t, (c) => {
    if (c.url.endsWith("pulls/7/reviews?per_page=30"))
      return json([
        {
          id: 1,
          user: { login: "reviewer" },
          state: "CHANGES_REQUESTED",
          commit_id: head,
          submitted_at: "2026-10-13T10:00:00Z",
          body: "please fix token=supersecretvalue123 " + "x".repeat(9000),
        },
      ]);
    if (c.url.endsWith("pulls/7/comments?per_page=30"))
      return json([
        {
          id: 9,
          user: { login: "reviewer" },
          path: "src/a.js",
          line: 12,
          in_reply_to_id: null,
          created_at: "2026-10-13T10:01:00Z",
          body: "nit",
        },
      ]);
    throw new Error(`unexpected ${c.method} ${c.url}`);
  });
  const r = await bridge(t)("github_pull_request_reviews", {
    repository,
    number: 7,
  });
  assert.equal(r.reviews[0].state, "CHANGES_REQUESTED");
  assert.ok(r.reviews[0].body.length <= 4000);
  assert.ok(!r.reviews[0].body.includes("supersecretvalue123"));
  assert.deepEqual(
    { path: r.comments[0].path, line: r.comments[0].line },
    { path: "src/a.js", line: 12 },
  );
});

test("commit list returns SHA, first message line and author only", async (t) => {
  const calls = mockFetch(t, () =>
    json([
      {
        sha: head,
        commit: {
          message: "feat: add thing\n\nlong body that must not be returned",
          author: { name: "Dev", date: "2026-10-13T09:00:00Z" },
        },
        author: { login: "ignored" },
      },
    ]),
  );
  const r = await bridge(t)("github_commits", {
    repository,
    ref: "feature/x",
    limit: 5,
  });
  assert.deepEqual(r.commits, [
    {
      sha: head,
      message: "feat: add thing",
      author: "Dev",
      date: "2026-10-13T09:00:00Z",
    },
  ]);
  assert.match(calls[0].url, /commits\?per_page=5&sha=feature%2Fx$/);
});

test("update_pull_request sends only the supplied fields and refuses empty or unknown changes", async (t) => {
  const calls = mockFetch(t, () =>
    json({
      number: 7,
      url: "https://api.github.com/repos/kmjtechno/kmj-codebridge/pulls/7",
      title: "New title",
      state: "open",
      draft: true,
      base: { ref: "main" },
      head: { sha: head },
      html_url: "https://github.com/x/y/pull/7",
    }),
  );
  const dispatch = bridge(t);
  const r = await dispatch("github_update_pull_request", {
    repository,
    number: 7,
    title: "New title",
    state: "open",
  });
  assert.equal(calls[0].method, "PATCH");
  assert.match(calls[0].url, /pulls\/7$/);
  assert.deepEqual(calls[0].body, { title: "New title", state: "open" });
  assert.equal(r.draft, true);
  await assert.rejects(
    dispatch("github_update_pull_request", { repository, number: 7 }),
    /GITHUB_PULL_REQUEST_NO_CHANGES/,
  );
  // No merge/draft/maintainer fields can be smuggled through this tool.
  await assert.rejects(
    dispatch("github_update_pull_request", {
      repository,
      number: 7,
      title: "t",
      draft: false,
    }),
  );
  await assert.rejects(
    dispatch("github_update_pull_request", {
      repository,
      number: 7,
      state: "merged",
    }),
  );
  assert.equal(calls.length, 1);
});

test("review_pull_request cannot approve and honours the expected head", async (t) => {
  const calls = mockFetch(t, (c) => {
    if (c.method === "GET") return json({ state: "open", head: { sha: head } });
    return json({
      id: 5,
      state: "CHANGES_REQUESTED",
      commit_id: head,
      pull_request_url: `https://api.github.com/repos/${repository}/pulls/7`,
      html_url: `https://github.com/${repository}/pull/7#pullrequestreview-5`,
    });
  });
  const dispatch = bridge(t);
  await assert.rejects(
    dispatch("github_review_pull_request", {
      repository,
      number: 7,
      event: "APPROVE",
      body: "lgtm",
    }),
  );
  assert.equal(calls.length, 0);

  await assert.rejects(
    dispatch("github_review_pull_request", {
      repository,
      number: 7,
      event: "COMMENT",
      body: "stale",
      expectedHeadSha: "b".repeat(40),
    }),
    /GITHUB_HEAD_MOVED/,
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET"],
  );

  const ok = await dispatch("github_review_pull_request", {
    repository,
    number: 7,
    event: "REQUEST_CHANGES",
    body: "needs a test",
    expectedHeadSha: head,
  });
  assert.equal(ok.id, 5);
  const post = calls.at(-1);
  assert.equal(post.method, "POST");
  assert.match(post.url, /pulls\/7\/reviews$/);
  assert.deepEqual(post.body, {
    body: "needs a test",
    event: "REQUEST_CHANGES",
    commit_id: head,
  });
});

test("reply_review_comment targets exactly one comment thread", async (t) => {
  const calls = mockFetch(t, () =>
    json({ id: 11, html_url: "https://github.com/x/y/pull/7#discussion_r11" }),
  );
  const r = await bridge(t)("github_reply_review_comment", {
    repository,
    number: 7,
    commentId: 9,
    body: "done",
  });
  assert.equal(r.id, 11);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, /pulls\/7\/comments\/9\/replies$/);
  assert.deepEqual(calls[0].body, { body: "done" });
});

test("every new tool enforces the repository allowlist and the public read-only mode", async (t) => {
  const calls = mockFetch(t, () => json({}));
  const dispatch = bridge(t);
  const other = "someone/else";
  const inputs = {
    github_pull_request_reviews: { number: 1 },
    github_commits: {},
    github_update_pull_request: { number: 1, title: "t" },
    github_review_pull_request: { number: 1, event: "COMMENT", body: "b" },
    github_reply_review_comment: { number: 1, commentId: 1, body: "b" },
  };
  for (const [name, input] of Object.entries(inputs))
    await assert.rejects(
      dispatch(name, { repository: other, ...input }),
      /GITHUB_REPOSITORY_DENIED/,
      name,
    );
  assert.equal(calls.length, 0);

  const readOnly = createGitHubBridge({
    apiBase: "https://api.github.com/",
    publicReadOnly: true,
    repositories: [repository],
    cacheSeconds: 30,
  });
  for (const name of [
    "github_update_pull_request",
    "github_review_pull_request",
    "github_reply_review_comment",
  ])
    await assert.rejects(
      readOnly(name, { repository, ...inputs[name] }),
      /GITHUB_WRITE_DISABLED/,
      name,
    );
  assert.equal(calls.length, 0);
});

test("update_pull_request with expectedHeadSha re-reads the PR and refuses a moved head without any PATCH", async (t) => {
  const calls = mockFetch(t, (c) => {
    if (c.method === "GET") return json({ state: "open", head: { sha: head } });
    return json({
      number: 7,
      url: "https://api.github.com/repos/kmjtechno/kmj-codebridge/pulls/7",
      title: "T",
      state: "open",
      draft: false,
      base: { ref: "main" },
      head: { sha: head },
      html_url: "https://github.com/x/y/pull/7",
    });
  });
  const dispatch = bridge(t);
  await assert.rejects(
    dispatch("github_update_pull_request", {
      repository,
      number: 7,
      title: "T",
      expectedHeadSha: "b".repeat(40),
    }),
    /GITHUB_HEAD_MOVED/,
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET"],
    "a stale head must never reach PATCH",
  );

  const ok = await dispatch("github_update_pull_request", {
    repository,
    number: 7,
    title: "T",
    expectedHeadSha: head,
  });
  assert.equal(ok.number, 7);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "PATCH"],
  );
  // The guard fields are never forwarded to GitHub.
  assert.deepEqual(calls.at(-1).body, { title: "T" });
});

test("update_pull_request guard refuses a pull request that is not open", async (t) => {
  const calls = mockFetch(t, () =>
    json({ state: "closed", head: { sha: head } }),
  );
  await assert.rejects(
    bridge(t)("github_update_pull_request", {
      repository,
      number: 7,
      base: "release",
      expectedHeadSha: head,
    }),
    /GITHUB_PULL_REQUEST_NOT_OPEN/,
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET"],
  );
});

test("closing a pull request needs explicit confirmation and no network call is made without it", async (t) => {
  const calls = mockFetch(t, (c) =>
    c.method === "GET"
      ? json({ state: "open", head: { sha: head } })
      : json({
          number: 7,
          url: "https://api.github.com/repos/kmjtechno/kmj-codebridge/pulls/7",
          title: "T",
          state: "closed",
          draft: false,
          base: { ref: "main" },
          head: { sha: head },
          html_url: "https://github.com/x/y/pull/7",
        }),
  );
  const dispatch = bridge(t);
  await assert.rejects(
    dispatch("github_update_pull_request", {
      repository,
      number: 7,
      state: "closed",
    }),
    /GITHUB_CLOSE_CONFIRMATION_REQUIRED/,
  );
  await assert.rejects(
    dispatch("github_update_pull_request", {
      repository,
      number: 7,
      state: "closed",
      confirmClose: false,
    }),
  );
  assert.equal(calls.length, 0);

  const closed = await dispatch("github_update_pull_request", {
    repository,
    number: 7,
    state: "closed",
    confirmClose: true,
    expectedHeadSha: head,
  });
  assert.equal(closed.state, "closed");
  assert.deepEqual(calls.at(-1).body, { state: "closed" });
  // Reopening is not a close and needs no confirmation.
  await dispatch("github_update_pull_request", {
    repository,
    number: 7,
    state: "open",
  });
  // The guard fields alone are not a change.
  await assert.rejects(
    dispatch("github_update_pull_request", {
      repository,
      number: 7,
      expectedHeadSha: head,
    }),
    /GITHUB_PULL_REQUEST_NO_CHANGES/,
  );
});

test("native branch sync is exact-head and never claims completion", async (t) => {
  const repo = { full_name: repository, default_branch: "main" };
  const calls = mockFetch(t, (c) =>
    c.method === "GET"
      ? json({
          state: "open",
          head: { sha: head, ref: "feat/test", repo },
          base: { ref: "main", repo },
        })
      : json({ message: "Updating pull request branch" }, 202),
  );
  const dispatch = bridge(t);
  const input = { repository, number: 7, updateBranch: true };
  await assert.rejects(
    dispatch("github_update_pull_request", input),
    /GITHUB_BRANCH_SYNC_HEAD_REQUIRED/,
  );
  await assert.rejects(
    dispatch("github_update_pull_request", {
      ...input,
      expectedHeadSha: head,
      title: "T",
    }),
    /GITHUB_BRANCH_SYNC_MODE_CONFLICT/,
  );
  assert.equal(calls.length, 0);
  await assert.rejects(
    dispatch("github_update_pull_request", {
      ...input,
      expectedHeadSha: "b".repeat(40),
    }),
    /GITHUB_HEAD_MOVED/,
  );
  const result = await dispatch("github_update_pull_request", {
    ...input,
    expectedHeadSha: head,
  });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "PUT"],
  );
  assert.match(calls.at(-1).url, /pulls\/7\/update-branch$/);
  assert.deepEqual(calls.at(-1).body, { expected_head_sha: head });
  assert.deepEqual(result, {
    number: 7,
    requestedHead: head,
    state: "BRANCH_SYNC_ACCEPTED_UNVERIFIED",
    branchUpdated: false,
    ciVerified: false,
  });
});

test("native branch sync refuses forks, protected targets and closed PRs", async (t) => {
  const repo = { full_name: repository, default_branch: "main" };
  const pull = {
    state: "open",
    head: { sha: head, ref: "feat/test", repo },
    base: { ref: "main", repo },
  };
  let current = pull;
  const calls = mockFetch(t, () => json(current));
  const dispatch = bridge(t);
  const input = {
    repository,
    number: 7,
    updateBranch: true,
    expectedHeadSha: head,
  };
  for (const candidate of [
    { ...pull, head: { ...pull.head, repo: { full_name: "other/repo" } } },
    { ...pull, head: { ...pull.head, ref: "main" } },
    { ...pull, head: { ...pull.head, ref: "release/47" } },
    { ...pull, base: { ...pull.base, ref: "other" } },
  ]) {
    current = candidate;
    await assert.rejects(
      dispatch("github_update_pull_request", input),
      /GITHUB_BRANCH_SYNC_SCOPE_DENIED/,
    );
  }
  current = { ...pull, state: "closed" };
  await assert.rejects(
    dispatch("github_update_pull_request", input),
    /GITHUB_PULL_REQUEST_NOT_OPEN/,
  );
  assert.equal(calls.length, 5);
  assert.ok(calls.every((c) => c.method === "GET"));
});

test("native branch sync rejects malformed asynchronous receipts", async (t) => {
  const repo = { full_name: repository, default_branch: "main" };
  let receipt = json({ message: "Updating pull request branch" });
  mockFetch(t, (c) =>
    c.method === "GET"
      ? json({
          state: "open",
          head: { sha: head, ref: "feat/test", repo },
          base: { ref: "main", repo },
        })
      : receipt,
  );
  const dispatch = bridge(t);
  const input = {
    repository,
    number: 7,
    updateBranch: true,
    expectedHeadSha: head,
  };
  await assert.rejects(
    dispatch("github_update_pull_request", input),
    /GITHUB_WRITE_RECEIPT_UNVERIFIED/,
  );
  receipt = json({ message: "unknown" }, 202);
  await assert.rejects(
    dispatch("github_update_pull_request", input),
    /GITHUB_WRITE_RECEIPT_UNVERIFIED/,
  );
});
