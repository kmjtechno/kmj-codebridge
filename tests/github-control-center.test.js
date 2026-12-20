import test from "node:test";
import assert from "node:assert/strict";
import { createGitHubBridge } from "../src/github.js";

const repository = "kmjtechno/kmj-cinecore";
const SHA = "a".repeat(40);

function bridge(t, readOnly = false) {
  const tokenEnv = "CODEBRIDGE_GH_CONTROL_CENTER_TEST_TOKEN";
  process.env[tokenEnv] = "x".repeat(40);
  t.after(() => delete process.env[tokenEnv]);
  return createGitHubBridge({
    apiBase: "https://api.github.com/",
    tokenEnv,
    publicReadOnly: readOnly,
    repositories: [repository],
    cacheSeconds: 30,
  });
}
function resp(value, status = 200) {
  return Response.json(value, { status });
}
function pathOf(url) {
  return new URL(String(url)).pathname;
}

test("one call lists bounded PR metadata without exposing credentials", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push({ url: String(url), auth: opts.headers.authorization });
    return resp([
      {
        number: 28,
        title: "Qt runtime",
        state: "open",
        draft: false,
        head: { sha: SHA, ref: "fix/qt" },
        base: { ref: "main" },
        updated_at: "2026-10-09T00:00:00Z",
        html_url: "https://github.com/kmjtechno/kmj-cinecore/pull/28",
      },
    ]);
  });
  const result = await bridge(t)("github_pull_requests", {
    repository,
    state: "open",
    limit: 1,
  });
  assert.equal(result.pullRequests[0].head, SHA);
  assert.equal(result.pullRequests[0].number, 28);
  assert.equal(result.possiblyMore, true);
  assert.ok(calls[0].url.includes("pulls?state=open&per_page=1"));
  assert.ok(!JSON.stringify(result).includes("x".repeat(20)));
  assert.match(calls[0].auth, /^Bearer /);
});

test("CI returns green only with complete exact-head checks AND workflow evidence", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = pathOf(url);
    requests.push(String(url));
    if (p.endsWith("/pulls/30"))
      return resp({
        state: "open",
        draft: true,
        head: { sha: SHA },
      });
    if (p.endsWith("/check-runs"))
      return resp({
        total_count: 2,
        check_runs: [
          { name: "ubuntu", status: "completed", conclusion: "success" },
          { name: "windows", status: "completed", conclusion: "success" },
        ],
      });
    if (p.endsWith("/actions/runs"))
      return resp({
        total_count: 1,
        workflow_runs: [
          {
            id: 17,
            name: "CineCore CI",
            status: "completed",
            conclusion: "success",
            head_sha: SHA,
          },
        ],
      });
    throw Error("Unexpected endpoint");
  });
  const value = await bridge(t)("github_pull_request_ci", {
    repository,
    number: 30,
  });
  assert.equal(value.head, SHA);
  assert.equal(value.draft, true);
  assert.equal(value.verdict, "green");
  assert.equal(value.verifiedComplete, true);
  assert.equal(value.checks.length, 2);
  assert.equal(value.workflows.length, 1);
  assert.ok(requests.some((url) => url.includes("head_sha=" + SHA)));
  assert.ok(!requests.some((url) => url.includes("token=")));
});

test("CI refuses false green for queued, failed, missing or truncated evidence", async (t) => {
  let state = "pending";
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = pathOf(url);
    if (p.endsWith("/pulls/28"))
      return resp({
        state: "open",
        head: { sha: SHA },
        draft: false,
      });
    if (p.endsWith("/check-runs"))
      return resp({
        total_count: state === "missing" ? 0 : state === "truncated" ? 101 : 1,
        check_runs: [
          { name: "Windows", status: "completed", conclusion: "success" },
        ],
      });
    if (p.endsWith("/actions/runs"))
      return resp({
        total_count: state === "missing" ? 0 : 1,
        workflow_runs:
          state === "missing"
            ? []
            : [
                {
                  id: 22,
                  name: "CI",
                  status: state === "pending" ? "queued" : "completed",
                  conclusion: state === "failed" ? "failure" : "success",
                  head_sha: SHA,
                },
              ],
      });
    throw Error("Unexpected endpoint");
  });
  const dispatch = bridge(t);
  for (const [scenario, expected] of [
    ["pending", "pending"],
    ["failed", "failed"],
    ["missing", "unverified"],
    ["truncated", "unverified"],
  ]) {
    state = scenario;
    const r = await dispatch("github_pull_request_ci", {
      repository,
      number: 28,
    });
    assert.equal(r.verdict, expected, scenario);
    assert.equal(r.verifiedComplete, false);
  }
});

test("CI reports skipped checks without declaring a test failure, green or merge-ready", async (t) => {
  let outcome = "skipped";
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const p = pathOf(url);
    if (options.method === "PUT") {
      writes++;
      throw new Error("UNAUTHORIZED_MERGE_ATTEMPT");
    }
    if (p.endsWith("/pulls/38"))
      return resp({ state: "open", draft: false, head: { sha: SHA } });
    if (p.endsWith("/check-runs"))
      return resp({
        total_count: 2,
        check_runs: [
          {
            id: 101,
            head_sha: SHA,
            name: "required-test",
            status: outcome === "pending" ? "queued" : "completed",
            conclusion: outcome === "pending" ? null : "success",
          },
          {
            id: 102,
            head_sha: SHA,
            name: "branch-only-optional",
            status: "completed",
            conclusion: outcome === "failed" ? "failure" : "skipped",
          },
        ],
      });
    if (p.endsWith("/actions/runs"))
      return resp({
        total_count: 2,
        workflow_runs: [
          {
            id: 201,
            head_sha: SHA,
            name: "CI",
            status: "completed",
            conclusion: "success",
          },
          {
            id: 202,
            head_sha: SHA,
            name: "Draft-only resolver",
            status: "completed",
            conclusion: "skipped",
          },
        ],
      });
    throw Error("Unexpected endpoint " + p);
  });
  const dispatch = bridge(t);
  for (const [value, verdict, skippedCount] of [
    ["skipped", "unverified", 2],
    ["failed", "failed", 1],
    ["pending", "pending", 2],
  ]) {
    outcome = value;
    const ci = await dispatch("github_pull_request_ci", {
      repository,
      number: 38,
    });
    assert.equal(ci.verdict, verdict);
    assert.equal(ci.evidenceComplete, true);
    assert.equal(ci.verifiedComplete, false);
    assert.equal(ci.skippedCount, skippedCount);
    assert.equal(ci.skippedIsUnverified, true);
    assert.equal(
      ci.checks[1].conclusion,
      value === "failed" ? "failure" : "skipped",
    );
    assert.equal(ci.workflows[1].conclusion, "skipped");
    await assert.rejects(
      dispatch("github_merge_pull_request", {
        repository,
        number: 38,
        expectedHeadSha: SHA,
        method: "squash",
      }),
      /GITHUB_CHECKS_NOT_GREEN/,
    );
  }
  assert.equal(writes, 0);
});

test("CI keeps Actions evidence when Checks access is denied and never reports green", async (t) => {
  let scenario = "success";
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = pathOf(url);
    if (p.endsWith("/pulls/31"))
      return resp({ state: "open", head: { sha: SHA }, draft: false });
    if (p.endsWith("/check-runs")) return new Response("{}", { status: 403 });
    if (p.endsWith("/actions/runs"))
      return resp({
        total_count: 1,
        workflow_runs: [
          {
            id: 31,
            name: "CI",
            status: scenario === "queued" ? "queued" : "completed",
            conclusion: scenario === "failed" ? "failure" : "success",
            head_sha: SHA,
          },
        ],
      });
    throw Error("Unexpected endpoint");
  });
  const dispatch = bridge(t);
  for (const [name, verdict] of [
    ["success", "unverified"],
    ["failed", "failed"],
    ["queued", "pending"],
  ]) {
    scenario = name;
    const r = await dispatch("github_pull_request_ci", {
      repository,
      number: 31,
    });
    assert.equal(r.verdict, verdict, name);
    assert.equal(r.verifiedComplete, false, name);
    assert.equal(r.evidenceComplete, false, name);
    assert.equal(r.evidenceSources.checks, "denied");
    assert.equal(r.evidenceSources.workflows, "complete");
    assert.equal(r.workflows.length, 1, "Actions evidence stays visible");
    assert.equal(r.checks.length, 0);
  }
});

test("CI keeps Checks evidence when Actions access is denied", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = pathOf(url);
    if (p.endsWith("/pulls/32"))
      return resp({ state: "open", head: { sha: SHA }, draft: false });
    if (p.endsWith("/check-runs"))
      return resp({
        total_count: 1,
        check_runs: [
          { name: "Windows", status: "completed", conclusion: "success" },
        ],
      });
    if (p.endsWith("/actions/runs")) return new Response("{}", { status: 403 });
    throw Error("Unexpected endpoint");
  });
  const r = await bridge(t)("github_pull_request_ci", {
    repository,
    number: 32,
  });
  assert.equal(r.verdict, "unverified");
  assert.equal(r.verifiedComplete, false);
  assert.equal(r.evidenceSources.workflows, "denied");
  assert.equal(r.evidenceSources.checks, "complete");
  assert.equal(r.checks.length, 1);
});

test("CI surfaces the denial when both evidence sources are denied", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = pathOf(url);
    if (p.endsWith("/pulls/33"))
      return resp({ state: "open", head: { sha: SHA }, draft: false });
    return new Response("{}", { status: 403 });
  });
  await assert.rejects(
    bridge(t)("github_pull_request_ci", { repository, number: 33 }),
    /GITHUB_AUTHORIZATION_FAILED/,
  );
});

test("issue read and bounded comment pages use repository allowlist", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = String(url);
    if (p.includes("/issues/22/comments"))
      return resp([
        {
          id: 10,
          body: "Status updated",
          user: { login: "reviewer" },
          created_at: "2026-10-09T10:00:00Z",
        },
      ]);
    if (p.endsWith("/issues/22"))
      return resp({
        number: 22,
        title: "Motion QA",
        body: "Hardware remains pending",
        state: "open",
        updated_at: "2026-10-09T10:00:00Z",
        labels: [{ name: "P0" }, { name: "blocked" }],
        html_url: "https://github.com/kmjtechno/kmj-cinecore/issues/22",
      });
    throw Error("Unexpected endpoint");
  });
  const dispatch = bridge(t);
  const issue = await dispatch("github_issue", { repository, number: 22 });
  const comments = await dispatch("github_issue_comments", {
    repository,
    number: 22,
    limit: 20,
  });
  assert.deepEqual(issue.labels, ["P0", "blocked"]);
  assert.equal(comments.comments[0].author, "reviewer");
  await assert.rejects(
    dispatch("github_issue", { repository: "other/private", number: 22 }),
    /GITHUB_REPOSITORY_DENIED/,
  );
});

test("write operations use fixed GitHub API endpoints and never return the token", async (t) => {
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const p = pathOf(url);
    writes.push({ url: p, options });
    if (p.endsWith("/repos/kmjtechno/kmj-cinecore"))
      return resp({
        full_name: repository,
        default_branch: "main",
      });
    if (p.endsWith("/contents/docs/new.md"))
      return resp({
        content: { path: "docs/new.md", sha: "c".repeat(40) },
        commit: { sha: "d".repeat(40) },
      });
    if (p.endsWith("/issues/22/comments"))
      return resp({
        id: 99,
        issue_url:
          "https://api.github.com/repos/kmjtechno/kmj-cinecore/issues/22",
        html_url:
          "https://github.com/kmjtechno/kmj-cinecore/issues/22#issuecomment-99",
      });
    if (p.endsWith("/issues"))
      return resp(
        {
          number: 32,
          url: "https://api.github.com/repos/kmjtechno/kmj-cinecore/issues/32",
          state: "open",
          html_url: "https://github.com/kmjtechno/kmj-cinecore/issues/32",
        },
        201,
      );
    throw Error("Unexpected endpoint " + p);
  });
  const dispatch = bridge(t);
  const issue = await dispatch("github_create_issue", {
    repository,
    title: "Need acceptance",
    body: "QA",
  });
  const comment = await dispatch("github_comment_issue", {
    repository,
    number: 22,
    body: "Test evidence pending",
  });
  const created = await dispatch("github_create_file", {
    repository,
    path: "docs/new.md",
    branch: "feat/new",
    content: "Verified document\n",
    message: "docs: new",
  });
  assert.equal(issue.number, 32);
  assert.equal(comment.id, 99);
  assert.equal(created.commit_sha, "d".repeat(40));
  const body = JSON.parse(
    writes.find((x) => x.url.endsWith("/contents/docs/new.md")).options.body,
  );
  assert.equal(body.sha, undefined);
  assert.equal(
    Buffer.from(body.content, "base64").toString("utf8"),
    "Verified document\n",
  );
  assert.equal(body.branch, "feat/new");
  assert.ok(
    !JSON.stringify({ issue, comment, created }).includes("x".repeat(20)),
  );
  const previousWrites = writes.length;
  await assert.rejects(
    dispatch("github_create_file", {
      repository,
      path: "docs/no.md",
      branch: "main",
      content: "no",
      message: "no",
    }),
    /GITHUB_DEFAULT_BRANCH_WRITE_DENIED/,
  );
  assert.equal(writes.filter((x) => x.options.method === "PUT").length, 1);
  assert.ok(writes.length >= previousWrites);
});

test("public-read mode cannot issue any of the new GitHub write operations", async (t) => {
  const dispatch = bridge(t, true);
  await assert.rejects(
    dispatch("github_create_issue", { repository, title: "no", body: "" }),
    /GITHUB_WRITE_DISABLED/,
  );
  await assert.rejects(
    dispatch("github_comment_issue", { repository, number: 1, body: "no" }),
    /GITHUB_WRITE_DISABLED/,
  );
});

test("CI remains unverified when GitHub returns another commit's workflow", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = pathOf(url);
    if (p.endsWith("/pulls/28"))
      return resp({ state: "open", head: { sha: SHA } });
    if (p.endsWith("/check-runs"))
      return resp({
        total_count: 1,
        check_runs: [
          { name: "build", status: "completed", conclusion: "success" },
        ],
      });
    if (p.endsWith("/actions/runs"))
      return resp({
        total_count: 1,
        workflow_runs: [
          {
            id: 78,
            name: "CI",
            status: "completed",
            conclusion: "success",
            head_sha: "b".repeat(40),
          },
        ],
      });
    throw Error("Unexpected endpoint");
  });
  const value = await bridge(t)("github_pull_request_ci", {
    repository,
    number: 28,
  });
  assert.equal(value.verdict, "unverified");
  assert.equal(value.verifiedComplete, false);
});

test("feature file creation refuses unknown default-branch metadata", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(options.method);
    return resp({ full_name: repository });
  });
  await assert.rejects(
    bridge(t)("github_create_file", {
      repository,
      path: "docs/new.md",
      branch: "feat/new",
      content: "safe\n",
      message: "docs: new",
    }),
    /GITHUB_DEFAULT_BRANCH_UNVERIFIED/,
  );
  assert.deepEqual(calls, ["GET"]);
});

test("GitHub HTTP 403 rate-limit headers are distinguished from authorization denial", async (t) => {
  let remaining = "0";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {},
      {
        status: 403,
        headers: remaining === "0" ? { "x-ratelimit-remaining": "0" } : {},
      },
    ),
  );
  const dispatch = bridge(t);
  await assert.rejects(
    dispatch("github_repository", { repository }),
    /GITHUB_RATE_LIMIT/,
  );
  remaining = "permission";
  await assert.rejects(
    dispatch("github_repository", { repository }),
    /GITHUB_AUTHORIZATION_FAILED/,
  );
});

test("native GitHub merge refuses draft PR before any CI query or write", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ path: pathOf(url), method: options.method });
    return resp({ state: "open", draft: true, head: { sha: SHA } });
  });
  await assert.rejects(
    bridge(t)("github_merge_pull_request", {
      repository,
      number: 28,
      expectedHeadSha: SHA,
      method: "squash",
    }),
    /GITHUB_DRAFT_PULL_REQUEST/,
  );
  assert.deepEqual(
    calls.map((call) => call.method),
    ["GET"],
  );
});

test("native GitHub merge fails closed for missing, pending, stale, or failed workflows", async (t) => {
  let scenario = "missing";
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = pathOf(url);
    requests.push({ path, method: options.method });
    if (path.endsWith("/pulls/28"))
      return resp({ state: "open", draft: false, head: { sha: SHA } });
    if (path.endsWith("/check-runs"))
      return resp({
        total_count: 1,
        check_runs: [
          {
            id: 101,
            head_sha: SHA,
            name: "verify",
            status: "completed",
            conclusion: "success",
          },
        ],
      });
    if (path.endsWith("/actions/runs"))
      return resp({
        total_count: scenario === "missing" ? 0 : 1,
        workflow_runs:
          scenario === "missing"
            ? []
            : [
                {
                  id: 201,
                  head_sha: scenario === "stale" ? "b".repeat(40) : SHA,
                  status: scenario === "pending" ? "queued" : "completed",
                  conclusion: scenario === "failed" ? "failure" : "success",
                },
              ],
      });
    if (path.endsWith("/pulls/28/merge"))
      return resp({ merged: true, sha: "c".repeat(40) });
    throw Error("Unexpected GitHub endpoint " + path);
  });

  const dispatch = bridge(t);
  for (const candidate of ["missing", "pending", "stale", "failed"]) {
    scenario = candidate;
    await assert.rejects(
      dispatch("github_merge_pull_request", {
        repository,
        number: 28,
        expectedHeadSha: SHA,
        method: "squash",
      }),
      /GITHUB_CHECKS_NOT_GREEN/,
      candidate,
    );
  }
  assert.equal(
    requests.filter((request) => request.method === "PUT").length,
    0,
  );

  scenario = "green";
  const merged = await dispatch("github_merge_pull_request", {
    repository,
    number: 28,
    expectedHeadSha: SHA,
    method: "squash",
  });
  assert.equal(merged.merged, true);
  assert.equal(merged.sha, "c".repeat(40));
  assert.equal(
    requests.filter((request) => request.method === "PUT").length,
    1,
  );
  assert.ok(requests.some((request) => request.path.endsWith("/actions/runs")));
});

for (const scenario of [
  "duplicate-check-ids",
  "duplicate-workflow-ids",
  "wrong-check-head",
]) {
  test(
    "native merge denies incomplete check identities: " + scenario,
    async (t) => {
      let writes = 0;
      t.mock.method(globalThis, "fetch", async (url, options) => {
        const location = pathOf(url);
        if (options.method === "PUT") {
          writes++;
          throw Error("UNAUTHORIZED_MERGE_ATTEMPT");
        }
        if (location.endsWith("/pulls/28"))
          return resp({ state: "open", draft: false, head: { sha: SHA } });
        if (location.endsWith("/check-runs")) {
          const check = {
            id: 101,
            head_sha: scenario === "wrong-check-head" ? "b".repeat(40) : SHA,
            status: "completed",
            conclusion: "success",
          };
          return resp({
            total_count: scenario === "duplicate-check-ids" ? 2 : 1,
            check_runs:
              scenario === "duplicate-check-ids"
                ? [check, { ...check }]
                : [check],
          });
        }
        if (location.endsWith("/actions/runs")) {
          const run = {
            id: 201,
            head_sha: SHA,
            status: "completed",
            conclusion: "success",
          };
          return resp({
            total_count: scenario === "duplicate-workflow-ids" ? 2 : 1,
            workflow_runs:
              scenario === "duplicate-workflow-ids" ? [run, { ...run }] : [run],
          });
        }
        throw Error("UNEXPECTED_GITHUB_ENDPOINT");
      });
      await assert.rejects(
        bridge(t)("github_merge_pull_request", {
          repository,
          number: 28,
          expectedHeadSha: SHA,
          method: "squash",
        }),
        /GITHUB_CHECKS_NOT_GREEN/,
      );
      assert.equal(writes, 0);
    },
  );
}

test("CI allows proven superseded cancellation on exact head", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const endpoint = pathOf(url);
    calls.push({ endpoint, method: options.method });
    if (endpoint.endsWith("/pulls/36"))
      return resp({ state: "open", draft: false, head: { sha: SHA } });
    if (endpoint.endsWith("/check-runs"))
      return resp({
        total_count: 1,
        check_runs: [
          {
            id: 201,
            head_sha: SHA,
            name: "verify (windows-latest)",
            status: "completed",
            conclusion: "success",
          },
        ],
      });
    if (endpoint.endsWith("/actions/runs"))
      return resp({
        total_count: 2,
        workflow_runs: [
          {
            id: 302,
            workflow_id: 81,
            name: "CodeBridge CI",
            event: "pull_request",
            created_at: "2026-12-05T16:40:00Z",
            head_sha: SHA,
            status: "completed",
            conclusion: "success",
          },
          {
            id: 301,
            workflow_id: 81,
            name: "CodeBridge CI",
            event: "push",
            created_at: "2026-12-05T16:35:00Z",
            head_sha: SHA,
            status: "completed",
            conclusion: "cancelled",
          },
        ],
      });
    if (endpoint.endsWith("/pulls/36/merge"))
      return resp({ merged: true, sha: "c".repeat(40) });
    throw Error("Unexpected endpoint " + endpoint);
  });
  const dispatch = bridge(t);
  const evidence = await dispatch("github_pull_request_ci", {
    repository,
    number: 36,
  });
  assert.equal(evidence.verdict, "green");
  assert.equal(evidence.verifiedComplete, true);
  assert.equal(evidence.workflows.length, 2, "preserve the cancelled evidence");
  assert.equal(evidence.workflows[1].supersededCancelled, true);
  // CI visibility is not merge authorization: the protected write gate
  // still requires every historical workflow to be fully successful.
  await assert.rejects(
    dispatch("github_merge_pull_request", {
      repository,
      number: 36,
      expectedHeadSha: SHA,
      method: "squash",
    }),
    /GITHUB_CHECKS_NOT_GREEN/,
  );
  assert.equal(calls.filter((call) => call.method === "PUT").length, 0);
});

test("CI rejects ambiguous cancelled workflow supersession", async (t) => {
  let active;
  let puts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const endpoint = pathOf(url);
    if (options.method === "PUT") {
      puts++;
      throw Error("UNAUTHORIZED_MERGE_ATTEMPT");
    }
    if (endpoint.endsWith("/pulls/37"))
      return resp({ state: "open", draft: false, head: { sha: SHA } });
    if (endpoint.endsWith("/check-runs"))
      return resp({
        total_count: 1,
        check_runs: [
          {
            id: 101,
            head_sha: SHA,
            name: "Windows",
            status: "completed",
            conclusion: "success",
          },
        ],
      });
    if (endpoint.endsWith("/actions/runs"))
      return resp({ total_count: 2, workflow_runs: active });
    throw Error("Unexpected GitHub endpoint " + endpoint);
  });
  const good = {
    id: 302,
    workflow_id: 81,
    name: "CodeBridge CI",
    head_sha: SHA,
    event: "pull_request",
    created_at: "2026-12-05T16:40:00Z",
    status: "completed",
    conclusion: "success",
  };
  const old = {
    ...good,
    id: 301,
    event: "push",
    created_at: "2026-12-05T16:35:00Z",
    conclusion: "cancelled",
  };
  const variants = [
    ["different workflow", { workflow_id: 82 }, {}, "failed"],
    ["missing cancellation time", {}, { created_at: null }, "failed"],
    ["time earlier", { created_at: "2026-12-05T16:30:00Z" }, {}, "failed"],
    ["later run id is not greater", { id: 300 }, {}, "failed"],
    ["old dispatch", {}, { event: "workflow_dispatch" }, "failed"],
    ["new dispatch", { event: "workflow_dispatch" }, {}, "failed"],
    ["real failure not forgiven", {}, { conclusion: "failure" }, "failed"],
    ["newer run queued", { status: "queued", conclusion: null }, {}, "pending"],
    ["stale cancelled head", {}, { head_sha: "b".repeat(40) }, "unverified"],
    ["duplicate run identity", { id: 301 }, {}, "unverified"],
  ];
  const dispatch = bridge(t);
  for (const [label, newer, older, verdict] of variants) {
    active = [
      { ...good, ...newer },
      { ...old, ...older },
    ];
    const result = await dispatch("github_pull_request_ci", {
      repository,
      number: 37,
    });
    assert.equal(result.verdict, verdict, label);
    assert.equal(result.verifiedComplete, false, label);
    await assert.rejects(
      dispatch("github_merge_pull_request", {
        repository,
        number: 37,
        expectedHeadSha: SHA,
        method: "squash",
      }),
      /GITHUB_CHECKS_NOT_GREEN/,
      label,
    );
  }
  assert.equal(puts, 0, "ambiguous evidence can never attempt a merge");
});
