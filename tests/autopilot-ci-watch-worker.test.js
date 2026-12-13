import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AutopilotJournal } from "../src/autopilot.js";
import {
  GitHubCiWatchWorker,
  startGitHubCiWatchWorker,
} from "../src/autopilot-ci-watch-worker.js";
import { agentSchema } from "../src/config.js";

const HEAD = "a".repeat(40);
const ENV = "CODEBRIDGE_TEST_CI_WATCH_TOKEN";
const SECRET = "s".repeat(40);
const REPO = "kmjtechno/kmj-codebridge";

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codebridge-ciwatch-"));
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  );
  if (overrides.absentToken) delete process.env[ENV];
  else process.env[ENV] = SECRET;
  t.after(() => delete process.env[ENV]);
  const journal = new AutopilotJournal(dir);
  let clock = 1000000;
  const calls = [];
  const config = {
    enabled: true,
    repository: REPO,
    branch: "main",
    workflow: "CodeBridge CI",
    job: "verify (ubuntu-24.04)",
    recipe: "format",
    tokenEnv: ENV,
    intervalSeconds: 900,
    ...overrides.watch,
  };
  const project = {
    id: "codebridge",
    root: "/nonexistent",
    writable: true,
    autopilotRepairWorker: {
      enabled: true,
      recipes: {
        format: {
          fixGate: "format",
          verifyGate: "check",
          paths: ["src/"],
        },
      },
    },
    autopilotCiWatch: config,
    ...overrides.project,
  };
  const client = async (url, options) => {
    calls.push({ url: String(url), options });
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.ok(String(url).startsWith("https://api.github.com/repos/" + REPO));
    if (overrides.httpFailure)
      return new Response("", { status: overrides.httpFailure });
    const page = Number(new URL(url).searchParams.get("page") ?? 1);
    if (String(url).includes("/actions/runs?"))
      return Response.json({
        total_count: overrides.runCount ?? 1,
        workflow_runs: overrides.runPages?.[page - 1] ??
          overrides.runs ?? [
            {
              id: 101,
              head_sha: overrides.runSha ?? HEAD,
              head_branch: "main",
              name: "CodeBridge CI",
              event: overrides.event ?? "push",
              status: overrides.runStatus ?? "completed",
              conclusion: overrides.runConclusion ?? "failure",
            },
          ],
      });
    if (String(url).includes("/actions/runs/101/jobs?"))
      return Response.json({
        total_count: overrides.jobCount ?? 1,
        jobs: overrides.jobPages?.[page - 1] ??
          overrides.jobs ?? [
            {
              id: 202,
              head_sha: overrides.jobSha ?? HEAD,
              name: "verify (ubuntu-24.04)",
              status: "completed",
              conclusion: overrides.jobConclusion ?? "failure",
              ...(overrides.omitSteps
                ? {}
                : {
                    steps:
                      overrides.steps === undefined
                        ? [
                            {
                              name: "Custom verification gate",
                              status: "completed",
                              conclusion: "failure",
                            },
                          ]
                        : overrides.steps,
                  }),
            },
          ],
      });
    throw Error("UNEXPECTED_API_REQUEST");
  };
  const worker = new GitHubCiWatchWorker({
    projects: [project],
    journal,
    licenseProvider: () => ({
      features: overrides.noExecute ? ["read", "write"] : ["execute"],
    }),
    identity: () => ({
      branch: overrides.localBranch ?? "main",
      head: overrides.localHead ?? HEAD,
    }),
    now: () => clock,
    fetchImpl: client,
  });
  return {
    worker,
    journal,
    calls,
    project,
    advance: (ms = 900000) => {
      clock += ms;
    },
    rewind: (ms) => {
      clock -= ms;
    },
    setClock: (value) => {
      clock = value;
    },
  };
}

test("failed exact-head GitHub Actions job queues a durable single repair task", async (t) => {
  const f = fixture(t);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].options.headers.authorization, "Bearer " + SECRET);
  assert.equal(f.journal.state.tasks.length, 1);
  const task = f.journal.state.tasks[0];
  assert.equal(task.key, "auto-repair:format:" + HEAD);
  assert.equal(task.state, "queued");
  assert.ok(!JSON.stringify(task).includes(SECRET));
  assert.match(task.objective, /FAILED_STAGE_UNKNOWN/);
  f.advance();
  await f.worker.tick();
  assert.equal(f.calls.length, 4);
  assert.equal(
    f.journal.state.tasks.length,
    1,
    "no duplicate per SHA and recipe",
  );
});

test("failed job-step evidence is summarized without exposing untrusted names", async (t) => {
  const f = fixture(t, {
    steps: [
      {
        name: "Check Prettier — SECRET_TOKEN=private",
        status: "completed",
        conclusion: "failure",
      },
    ],
  });
  await f.worker.tick();
  const task = f.journal.state.tasks[0];
  assert.match(task.objective, /FORMAT_STEP_FAILED/);
  assert.match(task.objective, /not verified root cause/);
  assert.doesNotMatch(task.objective, /SECRET_TOKEN|private|Prettier/);
  assert.equal(task.key, "auto-repair:format:" + HEAD);
});

test("incomplete, successful, unrelated, stale or non-push runs are never executable evidence", async (t) => {
  for (const options of [
    { runSha: "b".repeat(40) },
    { runStatus: "in_progress" },
    { runConclusion: "success" },
    { event: "pull_request" },
    { jobSha: "b".repeat(40) },
    { jobConclusion: "success" },
    { runCount: 11 },
    { runCount: 2 },
    { runCount: 0 },
    { jobCount: 2 },
    { jobCount: 0 },
    { jobCount: 51 },
  ]) {
    const f = fixture(t, options);
    await f.worker.tick();
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("duplicate CI runs or jobs cannot enqueue stale automatic repairs", async (t) => {
  const failedRun = {
    id: 101,
    head_sha: HEAD,
    head_branch: "main",
    name: "CodeBridge CI",
    event: "push",
    status: "completed",
    conclusion: "failure",
  };
  const failedJob = {
    id: 202,
    head_sha: HEAD,
    name: "verify (ubuntu-24.04)",
    status: "completed",
    conclusion: "failure",
  };
  for (const [options, expectedRequests] of [
    [{ runCount: 2, runs: [failedRun, { ...failedRun }] }, 1],
    [{ jobCount: 2, jobs: [failedJob, { ...failedJob }] }, 2],
  ]) {
    const f = fixture(t, options);
    await f.worker.tick();
    assert.equal(f.calls.length, expectedRequests);
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("zero-step, missing-step and non-failing-step jobs never enqueue repair work", async (t) => {
  for (const options of [
    { omitSteps: true },
    { steps: null },
    { steps: [] },
    { steps: [{ name: "Setup", status: "completed", conclusion: "success" }] },
    { steps: [{ name: "Tests", status: "in_progress", conclusion: null }] },
  ]) {
    const f = fixture(t, options);
    await f.worker.tick();
    assert.equal(f.calls.length, 2);
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("local branch or HEAD mismatch prevents all network requests", async (t) => {
  for (const o of [
    { localBranch: "feature" },
    { localHead: "invalid" },
    { localHead: "f".repeat(40) },
  ]) {
    const f = fixture(t, o);
    await f.worker.tick();
    if (o.localHead?.length === 40 && o.localBranch !== "feature") {
      assert.equal(f.journal.state.tasks.length, 0);
    } else {
      assert.equal(f.calls.length, 0);
    }
  }
});

test("no execution entitlement or missing private token fails closed", async (t) => {
  for (const options of [{ noExecute: true }, { absentToken: true }]) {
    const f = fixture(t, options);
    await f.worker.tick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("rate limits and provider errors never cause a hot-loop retry", async (t) => {
  const f = fixture(t, { httpFailure: 429 });
  await f.worker.tick();
  await f.worker.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.journal.state.tasks.length, 0);
  f.advance(899999);
  await f.worker.tick();
  assert.equal(f.calls.length, 1);
  f.advance(1);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
});

test("host clock rollback rebases CI watcher cooldown without a burst", async (t) => {
  const f = fixture(t, { httpFailure: 429 });
  await f.worker.tick();
  assert.equal(f.calls.length, 1);

  f.rewind(400000);
  await f.worker.tick();
  await f.worker.tick();
  assert.equal(f.calls.length, 1, "rollback cannot immediately retry");

  f.advance(899999);
  await f.worker.tick();
  assert.equal(f.calls.length, 1, "full new cooldown is required");

  f.advance(1);
  await f.worker.tick();
  assert.equal(f.calls.length, 2, "polling eventually resumes");
  assert.equal(f.journal.state.tasks.length, 0);
});

test("clock rollback does not duplicate exact-SHA CI repair admission", async (t) => {
  const f = fixture(t);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.journal.state.tasks.length, 1);

  f.rewind(400000);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
  f.advance();
  await f.worker.tick();
  assert.equal(f.calls.length, 4);
  assert.equal(f.journal.state.tasks.length, 1);
  assert.equal(f.journal.state.tasks[0].key, "auto-repair:format:" + HEAD);
});

test("invalid watcher clock never sends GitHub API requests", async (t) => {
  const f = fixture(t);
  f.setClock(Number.NaN);
  await f.worker.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.journal.state.tasks.length, 0);
  f.setClock(1000000);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
});

test("explicit public mode sends no token or paid provider calls", async (t) => {
  const f = fixture(t, {
    watch: { tokenEnv: undefined, publicReadOnly: true },
  });
  await f.worker.tick();
  assert.equal(f.calls[0].options.headers.authorization, undefined);
  assert.equal(f.journal.state.tasks.length, 1);
});

test("only opted-in writable projects with known repair recipe run", async (t) => {
  for (const project of [
    { writable: false },
    { autopilotRepairWorker: { enabled: false, recipes: {} } },
    { autopilotCiWatch: { enabled: false } },
  ]) {
    const f = fixture(t, { project });
    await f.worker.tick();
    assert.equal(f.calls.length, 0);
  }
});

test("schema rejects unknown repair recipes, missing permission source and unsafe inputs", () => {
  const raw = {
    gateway: "https://gateway.example.com",
    token: "t".repeat(40),
    id: "device1",
    tenant: "tenant1",
    stateDir: "/tmp/codebridge-state",
    projects: [
      {
        id: "codebridge",
        root: "/tmp/codebridge",
        writable: true,
        gates: {
          format: { command: "node" },
          check: { command: "node" },
        },
        autopilotRepairWorker: {
          enabled: true,
          recipes: {
            format: {
              fixGate: "format",
              verifyGate: "check",
              paths: ["src/"],
            },
          },
        },
        autopilotCiWatch: {
          enabled: true,
          repository: REPO,
          branch: "main",
          workflow: "CodeBridge CI",
          job: "verify (ubuntu-24.04)",
          recipe: "format",
          publicReadOnly: true,
        },
      },
    ],
    license: { mode: "free" },
  };
  assert.equal(agentSchema.safeParse(raw).success, true);
  const wrong = structuredClone(raw);
  wrong.projects[0].autopilotCiWatch.recipe = "unknown";
  assert.equal(agentSchema.safeParse(wrong).success, false);
  wrong.projects[0].autopilotCiWatch.recipe = "format";
  wrong.projects[0].autopilotCiWatch.publicReadOnly = false;
  assert.equal(agentSchema.safeParse(wrong).success, false);
  wrong.projects[0].autopilotCiWatch.publicReadOnly = true;
  wrong.projects[0].autopilotCiWatch.repository = "kmjtechno/../admin";
  assert.equal(agentSchema.safeParse(wrong).success, false);
});

test("watch worker disabled entirely creates no timers", async () => {
  const noOp = startGitHubCiWatchWorker({
    projects: [],
    journal: null,
    licenseProvider: null,
  });
  assert.deepEqual(noOp.enabledProjects, []);
  await noOp.close();
});

test("CI observation cannot enqueue after head, grant or admission changes", async (t) => {
  for (const change of [
    (worker) => {
      worker.identity = () => ({ branch: "main", head: "b".repeat(40) });
    },
    (worker) => {
      worker.identity = () => ({ branch: "feature", head: HEAD });
    },
    (worker) => {
      worker.licenseProvider = () => ({ features: ["read"] });
    },
    (worker) => {
      worker.canStart = () => false;
    },
  ]) {
    const f = fixture(t);
    const fetchBefore = f.worker.fetchImpl;
    f.worker.fetchImpl = async (...args) => {
      const response = await fetchBefore(...args);
      if (String(args[0]).includes("/actions/runs/101/jobs?")) change(f.worker);
      return response;
    };
    await f.worker.tick();
    assert.equal(f.calls.length, 2);
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("distinct job IDs with the same exact-head name cannot admit a repair", async (t) => {
  const failed = {
    id: 202,
    head_sha: HEAD,
    name: "verify (ubuntu-24.04)",
    status: "completed",
    conclusion: "failure",
    steps: [{ name: "Tests", status: "completed", conclusion: "failure" }],
  };
  for (const other of [
    { ...failed, id: 203 },
    { ...failed, id: 203, conclusion: "success" },
    { ...failed, id: 203, status: "in_progress", conclusion: null },
  ]) {
    const f = fixture(t, { jobCount: 2, jobs: [failed, other] });
    await f.worker.tick();
    assert.equal(f.journal.state.tasks.length, 0);
  }
  const f = fixture(t, {
    jobCount: 2,
    jobs: [failed, { ...failed, id: 203, name: "other job" }],
  });
  await f.worker.tick();
  assert.equal(f.journal.state.tasks.length, 1);
});

test("async identity does not block worker admission or permit stale grants", async (t) => {
  for (const revokeOn of [1, 2]) {
    const f = fixture(t);
    let reads = 0;
    f.worker.identity = async () => {
      await Promise.resolve();
      reads += 1;
      if (reads === revokeOn) f.worker.canStart = () => false;
      return { head: HEAD, branch: "main" };
    };
    await f.worker.tick();
    assert.equal(f.calls.length, revokeOn === 1 ? 0 : 2);
    assert.equal(f.journal.state.tasks.length, 0);
    assert.equal(f.worker.busy, false);
  }
});

test("async identity preserves exact-head repair admission", async (t) => {
  const f = fixture(t);
  f.worker.identity = async () => ({ head: HEAD, branch: "main" });
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.journal.state.tasks.length, 1);
});

test("closing CI watch aborts its in-flight request and ignores late failure evidence", async (t) => {
  const f = fixture(t);
  const entered = Promise.withResolvers();
  const responseReady = Promise.withResolvers();
  let requestSignal;
  let requests = 0;
  const running = startGitHubCiWatchWorker({
    projects: [f.project, { ...f.project, id: "other-project" }],
    journal: f.journal,
    licenseProvider: f.worker.licenseProvider,
    identity: f.worker.identity,
    now: f.worker.now,
    fetchImpl: async (url, options) => {
      requests += 1;
      if (requests === 1) {
        requestSignal = options.signal;
        entered.resolve();
        // Deliberately model a transport which delivers a response after
        // cancellation: its evidence still must not create durable work.
        await responseReady.promise;
      }
      return f.worker.fetchImpl(url, options);
    },
  });
  await entered.promise;
  const closing = running.close();
  const abortedAtClose = requestSignal.aborted;
  responseReady.resolve();
  await closing;
  assert.equal(abortedAtClose, true);
  assert.equal(requests, 1, "shutdown must not poll another project or job");
  assert.equal(f.journal.state.tasks.length, 0);
  assert.equal(running.isIdle(), true);
});

test("closing CI watch cancels a pending local identity read before network work", async (t) => {
  const f = fixture(t);
  const entered = Promise.withResolvers();
  const identityReady = Promise.withResolvers();
  let identitySignal;
  const running = startGitHubCiWatchWorker({
    projects: [f.project],
    journal: f.journal,
    licenseProvider: f.worker.licenseProvider,
    identity: async (_root, { signal } = {}) => {
      identitySignal = signal;
      entered.resolve();
      await identityReady.promise;
      return { head: HEAD, branch: "main" };
    },
    now: f.worker.now,
    fetchImpl: f.worker.fetchImpl,
  });
  await entered.promise;
  const closing = running.close();
  const abortedAtClose = identitySignal?.aborted;
  identityReady.resolve();
  await closing;
  assert.equal(abortedAtClose, true);
  assert.equal(f.calls.length, 0);
  assert.equal(f.journal.state.tasks.length, 0);
  assert.equal(running.isIdle(), true);
});

test("CI watch rechecks admission before fetching job details", async (t) => {
  for (const revoke of [
    (worker) => {
      worker.canStart = () => false;
    },
    (worker) => {
      worker.licenseProvider = () => ({ features: ["read"] });
    },
  ]) {
    const f = fixture(t);
    const fetchBefore = f.worker.fetchImpl;
    f.worker.fetchImpl = async (...args) => {
      const response = await fetchBefore(...args);
      revoke(f.worker);
      return response;
    };
    await f.worker.tick();
    assert.equal(f.calls.length, 1);
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("complete bounded multi-page CI snapshots admit exact-head repair", async (t) => {
  const run = {
    id: 101,
    head_sha: HEAD,
    head_branch: "main",
    name: "CodeBridge CI",
    event: "push",
    status: "completed",
    conclusion: "failure",
  };
  const job = {
    id: 202,
    head_sha: HEAD,
    name: "verify (ubuntu-24.04)",
    status: "completed",
    conclusion: "failure",
    steps: [{ name: "Tests", status: "completed", conclusion: "failure" }],
  };
  const otherRuns = Array.from({ length: 10 }, (_, i) => ({
    ...run,
    id: 300 + i,
    name: "other workflow",
  }));
  const otherJobs = Array.from({ length: 50 }, (_, i) => ({
    ...job,
    id: 400 + i,
    name: "other job",
  }));
  const f = fixture(t, {
    runCount: 11,
    runPages: [otherRuns, [run]],
    jobCount: 51,
    jobPages: [otherJobs, [job]],
  });
  await f.worker.tick();
  assert.equal(f.calls.length, 4);
  assert.equal(f.journal.state.tasks.length, 1);
  assert.equal(f.journal.state.tasks[0].key, "auto-repair:format:" + HEAD);

  const repeated = fixture(t, {
    runCount: 11,
    runPages: [otherRuns, [otherRuns[0]]],
  });
  await repeated.worker.tick();
  assert.equal(repeated.calls.length, 2);
  assert.equal(repeated.journal.state.tasks.length, 0);

  const pending = fixture(t, {
    runCount: 11,
    runPages: [
      [run, ...otherRuns.slice(0, 9)],
      [{ ...run, id: 999, status: "in_progress", conclusion: null }],
    ],
  });
  await pending.worker.tick();
  assert.equal(pending.calls.length, 2);
  assert.equal(pending.journal.state.tasks.length, 0);

  const ambiguous = fixture(t, {
    jobCount: 51,
    jobPages: [[job, ...otherJobs.slice(0, 49)], [{ ...job, id: 999 }]],
  });
  await ambiguous.worker.tick();
  assert.equal(ambiguous.calls.length, 3);
  assert.equal(ambiguous.journal.state.tasks.length, 0);
});

test("unsafe CI clocks and deadline overflow fail closed", async (t) => {
  for (const clock of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER - 100]) {
    const f = fixture(t);
    f.setClock(clock);
    await f.worker.tick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.journal.state.tasks.length, 0);
    f.setClock(1000000);
    await f.worker.tick();
    assert.equal(f.calls.length, 2);
  }
});

test("CI API failure cooldown holds for authorization and server errors", async (t) => {
  for (const status of [403, 429, 500, 502, 503, 504]) {
    const f = fixture(t, { httpFailure: status });
    await f.worker.tick();
    await f.worker.tick();
    assert.equal(f.calls.length, 1);
    f.advance(899999);
    await f.worker.tick();
    assert.equal(f.calls.length, 1);
    f.advance(1);
    await f.worker.tick();
    assert.equal(f.calls.length, 2);
    assert.equal(f.journal.state.tasks.length, 0);
  }
});

test("mission PR watcher pins same repository, base, run and attempt", async (t) => {
  const branch = "integration/mission-one-pass";
  const baseSha = "b".repeat(40);
  const repo = { id: 123, full_name: REPO };
  const pr = {
    number: 42,
    state: "open",
    head: { ref: branch, sha: HEAD, repo },
    base: { ref: "main", sha: baseSha, repo },
  };
  const run = {
    id: 101,
    run_attempt: 2,
    head_sha: HEAD,
    head_branch: branch,
    name: "CodeBridge CI",
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    head_repository: repo,
    repository: repo,
    pull_requests: [{ number: 42, head: pr.head, base: pr.base }],
  };
  for (const scenario of [
    "exact",
    "fork",
    "stale-base",
    "closed",
    "wrong-attempt",
    "rerun",
    "newer-pending",
    "newer-ambiguous",
    "pr-drift",
  ]) {
    const f = fixture(t, {
      watch: { branch, pullRequest: { number: 42, baseSha } },
      localBranch: branch,
    });
    let reads = 0;
    let polls = 0;
    f.worker.fetchImpl = async (url) => {
      if (url.endsWith("/pulls/42")) {
        reads++;
        const observed = structuredClone(pr);
        if (scenario === "fork") observed.head.repo.full_name = "fork/repo";
        if (scenario === "stale-base") observed.base.sha = HEAD;
        if (scenario === "closed") observed.state = "closed";
        if (scenario === "pr-drift" && reads > 1) observed.head.sha = baseSha;
        return Response.json(observed);
      }
      if (url.includes("/actions/runs?")) {
        polls++;
        const observed = structuredClone(run);
        if (scenario === "rerun" && polls > 1) observed.run_attempt++;
        const runs = [observed];
        if (scenario === "newer-pending" && polls > 1)
          runs.push({ ...observed, id: 102, status: "in_progress" });
        if (scenario === "newer-ambiguous")
          runs.push({ ...observed, id: 102, pull_requests: [] });
        return Response.json({
          total_count: runs.length,
          workflow_runs: runs,
        });
      }
      assert.ok(url.includes("/actions/runs/101/attempts/2/jobs?"));
      return Response.json({
        total_count: 1,
        jobs: [
          {
            id: 202,
            run_id: 101,
            run_attempt: scenario === "wrong-attempt" ? 1 : 2,
            head_sha: HEAD,
            name: "verify (ubuntu-24.04)",
            status: "completed",
            conclusion: "failure",
            steps: [{ status: "completed", conclusion: "failure" }],
          },
        ],
      });
    };
    await f.worker.tick();
    assert.equal(
      f.journal.state.tasks.length,
      scenario === "exact" ? 1 : 0,
      scenario,
    );
    if (scenario === "exact") {
      assert.equal(f.journal.state.tasks[0].key, "auto-repair:format:" + HEAD);
      f.advance();
      await f.worker.tick();
      assert.equal(f.journal.state.tasks.length, 1);
    }
  }
});

test("CI repair admission survives terminal pruning and agent restart", async (t) => {
  const f = fixture(t);
  await f.worker.tick();
  const task = f.journal.claim("codebridge");
  assert.equal(task.key, "auto-repair:format:" + HEAD);
  f.journal.complete(task.id, "codebridge", {
    state: "succeeded",
    result: "reviewable patch",
    leaseToken: task.leaseToken,
  });
  const root = f.journal.dir;
  const reopened = new AutopilotJournal(root, { maxTasks: 1 });
  reopened.enqueue({
    project: "codebridge",
    key: "independent",
    objective: "Continue unrelated work",
  });
  assert.equal(reopened.state.tasks.length, 1);
  assert.equal(reopened.state.tasks[0].key, "independent");
  assert.deepEqual(reopened.state.ciRepairAdmissions, [
    { project: "codebridge", key: task.key, taskId: task.id },
  ]);
  const again = new AutopilotJournal(root, { maxTasks: 1 });
  f.worker.journal = again;
  f.advance();
  await f.worker.tick();
  assert.equal(again.state.tasks[0].key, "independent");
  assert.equal(again.state.ciRepairAdmissions.length, 1);
  const unrelated = again.claim("codebridge");
  assert.equal(unrelated.key, "independent");
});

test("malformed durable CI repair admissions fail closed on restart", async (t) => {
  const f = fixture(t);
  await f.worker.tick();
  const file = path.join(f.journal.dir, "state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.ciRepairAdmissions.push(state.ciRepairAdmissions[0]);
  fs.writeFileSync(file, JSON.stringify(state));
  assert.throws(
    () => new AutopilotJournal(f.journal.dir),
    /CORRUPT_AUTOPILOT_STATE/,
  );
});

test("mission-bound watcher persists pending and completed observations without blocking other tasks", async (t) => {
  const branch = "integration/mission-observed";
  const baseSha = "b".repeat(40);
  const policyDigest = "c".repeat(64);
  const f = fixture(t, {
    watch: { branch, pullRequest: { number: 51, baseSha } },
    localBranch: branch,
  });
  const mission = f.journal.compileMission({
    project: "codebridge",
    key: "observed",
    objective: "Retain exact CI observation",
    tasks: [{ key: "independent", objective: "Continue", dependsOn: [] }],
    definitionOfDone: "Verified independently",
  });
  Object.assign(f.project.autopilotCiWatch.pullRequest, {
    missionId: mission.id,
    policyDigest,
  });
  const repo = { id: 123, full_name: REPO };
  const pr = {
    number: 51,
    state: "open",
    head: { ref: branch, sha: HEAD, repo },
    base: { ref: "main", sha: baseSha, repo },
  };
  let status = "in_progress";
  let conclusion = null;
  f.worker.fetchImpl = async (url) => {
    if (url.endsWith("/pulls/51")) return Response.json(pr);
    assert.ok(url.includes("/actions/runs?"));
    return Response.json({
      total_count: 1,
      workflow_runs: [
        {
          id: 201,
          run_attempt: 1,
          head_sha: HEAD,
          head_branch: branch,
          name: "CodeBridge CI",
          event: "pull_request",
          status,
          conclusion,
          head_repository: repo,
          repository: repo,
          pull_requests: [{ number: 51, head: pr.head, base: pr.base }],
        },
      ],
    });
  };
  await f.worker.tick();
  let observed = f.journal.missionStatus(mission.id, "codebridge");
  assert.equal(observed.ciObservation.status, "in_progress");
  assert.equal(observed.ciObservation.mergeAuthorized, false);
  assert.equal(observed.tasks[0].ready, true);
  f.worker.journal = new AutopilotJournal(f.journal.dir);
  f.advance();
  status = "completed";
  conclusion = "success";
  await f.worker.tick();
  observed = f.worker.journal.missionStatus(mission.id, "codebridge");
  assert.equal(observed.ciObservation.conclusion, "success");
  assert.equal(observed.ciObservation.requiredChecksVerified, false);
  assert.equal(observed.ciObservation.historicalOnly, true);
  assert.equal(observed.tasks[0].ready, true);
  assert.equal(f.worker.journal.state.tasks.length, 1);
});

test("provider Retry-After extends configured poll interval without repair", async (t) => {
  const f = fixture(t);
  let calls = 0;
  f.worker.fetchImpl = async () => {
    calls++;
    return new Response("", {
      status: 429,
      headers: { "retry-after": "1800" },
    });
  };
  await f.worker.tick();
  f.advance();
  await f.worker.tick();
  assert.equal(calls, 1);
  f.advance();
  await f.worker.tick();
  assert.equal(calls, 2);
  assert.equal(f.journal.state.tasks.length, 0);
});

test("clock rollback preserves a longer provider cooldown across repeated adjustments", async (t) => {
  const f = fixture(t);
  let calls = 0;
  f.worker.fetchImpl = async () => {
    calls++;
    return new Response("", {
      status: 429,
      headers: { "retry-after": "3600" },
    });
  };
  await f.worker.tick();
  assert.equal(calls, 1);

  f.rewind(400000);
  await f.worker.tick();
  f.advance(600000);
  await f.worker.tick();
  assert.equal(calls, 1);

  // A second rollback carries the remaining provider cooldown rather than
  // replacing it with the shorter ordinary interval.
  f.rewind(200000);
  await f.worker.tick();
  f.advance(2999999);
  await f.worker.tick();
  assert.equal(calls, 1);
  f.advance(1);
  await f.worker.tick();
  assert.equal(calls, 2);
  assert.equal(f.journal.state.tasks.length, 0);
});

test("rate-limit reset cooldown survives a backward wall-clock adjustment", async (t) => {
  const f = fixture(t);
  let calls = 0;
  f.worker.fetchImpl = async () => {
    calls++;
    return new Response("", {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "4600",
      },
    });
  };
  await f.worker.tick();
  f.rewind(300000);
  await f.worker.tick();
  f.advance(3599999);
  await f.worker.tick();
  assert.equal(calls, 1);
  f.advance(1);
  await f.worker.tick();
  assert.equal(calls, 2);
  assert.equal(f.journal.state.tasks.length, 0);
});
