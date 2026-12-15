import test from "node:test";
import assert from "node:assert/strict";
import { GitHubCiWatchWorker } from "../src/autopilot-ci-watch-worker.js";
import { agentSchema } from "../src/config.js";

const repo = "kmjtechno/kmj-mail-engine";
const head = "a".repeat(40);
const base = "b".repeat(40);
const target = (number = 107) => ({
  number,
  branch: "feat/mail-" + number,
  headSha: head,
  baseSha: base,
  workflow: "Public mail policy",
});

function fixture(overrides = {}) {
  let now = 1000000;
  const calls = [];
  const observations = [];
  const project = {
    id: "kmj-mail-engine",
    root: "/never-read",
    writable: false,
    ownerCiObserve: {
      enabled: true,
      repository: repo,
      publicReadOnly: true,
      intervalSeconds: 900,
      targets: [target(), target(108)],
    },
  };
  const identity = (pin) => ({
    number: pin.number,
    state: "open",
    head: {
      ref: pin.branch,
      sha: overrides.wrongHead ? "c".repeat(40) : head,
      repo: { id: 1, full_name: repo },
    },
    base: { ref: "main", sha: base, repo: { id: 1, full_name: repo } },
  });
  let current = target();
  const worker = new GitHubCiWatchWorker({
    projects: [project],
    journal: {
      enqueue() {
        assert.fail("observer must not enqueue repair");
      },
      recordMissionCiObservation() {
        assert.fail("observer must not publish trusted mission evidence");
      },
    },
    identity() {
      assert.fail("observer must not inspect checkout");
    },
    licenseProvider: () => ({
      owner_unlimited: overrides.customer !== true,
      state: overrides.state ?? "ACTIVE",
      features: ["read", "write", "execute"],
    }),
    postOwnerObservation(projectId, row) {
      observations.push({ projectId, ...row });
    },
    now: () => now,
    fetchImpl: async (url, options) => {
      calls.push(String(url));
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.authorization, undefined);
      if (overrides.rateLimit)
        return new Response("", {
          status: 429,
          headers: { "retry-after": "1800" },
        });
      if (String(url).includes("/pulls/")) {
        const number = Number(String(url).split("/").at(-1));
        current = target(number);
        const pr = identity(current);
        if (overrides.foreign) pr.head.repo.full_name = "foreign/repo";
        if (overrides.baseChanged && calls.length === 4)
          pr.base.sha = "c".repeat(40);
        return Response.json(pr);
      }
      const pr = identity(current);
      const run = {
        id: current.number + 100,
        run_attempt: 1,
        head_sha: head,
        head_branch: current.branch,
        name: current.workflow,
        event: "pull_request",
        status: "completed",
        conclusion: "success",
        head_repository: { id: 1 },
        repository: { id: 1 },
        pull_requests: [
          { number: current.number, head: pr.head, base: pr.base },
        ],
      };
      if (overrides.revokeAfterFirstPage) {
        overrides.customer = true;
        return Response.json({
          total_count: 11,
          workflow_runs: Array.from({ length: 10 }, (_, i) => ({
            ...run,
            id: run.id + i,
          })),
        });
      }
      return Response.json({ total_count: 1, workflow_runs: [run] });
    },
  });
  return {
    worker,
    calls,
    observations,
    advance: (ms) => {
      now += ms;
    },
  };
}

test("owner observer covers concurrent PRs without repair or checkout access", async () => {
  const f = fixture();
  await f.worker.tick();
  await f.worker.tick();
  assert.equal(f.observations.length, 2);
  assert.equal(f.calls.length, 8);
  assert.equal(f.observations[0].projectId, "kmj-mail-engine");
  assert.equal(f.observations[0].evidenceSha, head);
  assert.equal(f.observations[0].reportedGate, "unknown");
  assert.match(f.observations[0].note, /not all-check/);
  assert.notEqual(f.observations[0].requestKey, f.observations[1].requestKey);
  await f.worker.tick();
  assert.equal(f.calls.length, 8);
  f.advance(900000);
  await f.worker.tick();
  assert.equal(
    f.observations[0].requestKey,
    f.observations[2].requestKey,
    "unchanged receipt uses same durable mailbox key",
  );
});

test("customer and expired signed owner cannot use remote observer", async () => {
  for (const overrides of [{ customer: true }, { state: "GRACE" }]) {
    const f = fixture(overrides);
    await f.worker.tick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.observations.length, 0);
  }
});

test("stale head, foreign repo and moving base never emit observation", async () => {
  for (const overrides of [
    { wrongHead: true },
    { foreign: true },
    { baseChanged: true },
  ]) {
    const f = fixture(overrides);
    await f.worker.tick();
    assert.equal(f.observations.length, 0);
  }
});

test("rate limit pauses other owner targets as well", async () => {
  const f = fixture({ rateLimit: true });
  await f.worker.tick();
  await f.worker.tick();
  f.advance(900000);
  await f.worker.tick();
  assert.equal(f.calls.length, 1);
  f.advance(900000);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.observations.length, 0);
});

test("owner observer configuration rejects foreign repo and duplicate pins", () => {
  const raw = {
    gateway: "https://gateway.example.com",
    token: "t".repeat(40),
    id: "device1",
    tenant: "tenant1",
    stateDir: "/tmp/codebridge-state",
    projects: [
      {
        id: "kmj-mail-engine",
        root: "/tmp/mail",
        writable: false,
        ownerCiObserve: {
          enabled: true,
          repository: repo,
          publicReadOnly: true,
          targets: [target()],
        },
      },
    ],
    license: { mode: "free" },
  };
  assert.equal(agentSchema.safeParse(raw).success, true);
  const invalid = structuredClone(raw);
  invalid.projects[0].ownerCiObserve.repository = "foreign/repo";
  assert.equal(agentSchema.safeParse(invalid).success, false);
  invalid.projects[0].ownerCiObserve.repository = repo;
  invalid.projects[0].ownerCiObserve.targets.push(target());
  assert.equal(agentSchema.safeParse(invalid).success, false);
});

test("owner entitlement revocation during pagination stops the next request", async () => {
  const f = fixture({ revokeAfterFirstPage: true });
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.observations.length, 0);
  await f.worker.tick();
  assert.equal(f.calls.length, 2);
});
