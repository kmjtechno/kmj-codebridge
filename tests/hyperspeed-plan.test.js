import test from "node:test";
import assert from "node:assert/strict";
import { planHyperSpeed } from "../src/hyperspeed-plan.js";

const task = (id, overrides = {}) => ({
  id,
  kind: "code",
  estimateMinutes: 12,
  priority: 50,
  dependsOn: [],
  paths: [id],
  dataClass: "private",
  ...overrides,
});
const pool = (id, overrides = {}) => ({
  id,
  kinds: ["code", "test", "research", "review", "docs"],
  enabled: true,
  unitCostUsd: 0,
  remainingRequests: 10,
  requestsPerMinute: 10,
  mode: "cloud",
  canProcessPrivateCode: false,
  quotaVerified: false,
  ...overrides,
});
const plan = (tasks, pools, effectiveMaxConcurrent = 3, extra = {}) =>
  planHyperSpeed({
    tasks,
    pools,
    capacity: { effectiveMaxConcurrent, blocked: false },
    ...extra,
  });

test("never increases licensed slots or claims real execution", () => {
  const result = plan(
    [
      task("alpha", { dataClass: "public" }),
      task("beta", { dataClass: "public" }),
    ],
    [pool("free")],
    1,
  );
  assert.equal(result.authorizedSlots, 1);
  assert.equal(result.waves.length, 2);
  assert.equal(result.scheduledCount, 2);
  assert.equal(result.modeledOnly, true);
  assert.equal(result.quotaEntitlementsVerified, false);
});

test("parallelizes independent paths only when eligible free quotas exist", () => {
  const result = plan(
    [
      task("a", { paths: ["app/a"], dataClass: "public" }),
      task("b", { paths: ["app/b"], dataClass: "public" }),
      task("c", {
        dependsOn: ["a", "b"],
        paths: ["app/c"],
        dataClass: "public",
      }),
    ],
    [pool("free", { remainingRequests: 3 })],
  );
  assert.deepEqual(
    result.waves.map((wave) => wave.length),
    [2, 1],
  );
  assert.equal(result.scheduledCount, 3);
});

test("overlapping file scopes cannot share the same wave", () => {
  const result = plan(
    [
      task("a", { paths: ["app/src"], dataClass: "public" }),
      task("b", { paths: ["app/src/main.ts"], dataClass: "public" }),
    ],
    [pool("free")],
    3,
  );
  assert.deepEqual(
    result.waves.map((wave) => wave.length),
    [1, 1],
  );
});

test("protects private source unless the selected pool is approved for it", () => {
  const denied = plan([task("secret")], [pool("free")]);
  assert.equal(denied.scheduledCount, 0);
  assert.equal(denied.blocked.secret, "NO_ELIGIBLE_FREE_MODEL");
  const accepted = plan(
    [task("secret")],
    [pool("private", { canProcessPrivateCode: true })],
  );
  assert.equal(accepted.scheduledCount, 1);
  assert.equal(accepted.modeledOnly, true);
});

test("paid, unavailable and exhausted model pools never get selected", () => {
  const result = plan(
    [task("a", { dataClass: "public" })],
    [
      pool("paid", { enabled: false, unitCostUsd: 1 }),
      pool("disabled", { enabled: false }),
      pool("empty", { remainingRequests: 0 }),
    ],
  );
  assert.equal(result.scheduledCount, 0);
  assert.equal(result.blocked.a, "NO_ELIGIBLE_FREE_MODEL");
});

test("offline local backup stays off unless explicitly permitted", () => {
  const tasks = [task("a")];
  const providers = [
    pool("local", {
      mode: "local",
      canProcessPrivateCode: true,
    }),
  ];
  assert.equal(plan(tasks, providers).scheduledCount, 0);
  assert.equal(
    plan(tasks, providers, 1, { allowLocal: true }).scheduledCount,
    1,
  );
});

test("never consumes more provider RPM than modeled per wave", () => {
  const result = plan(
    [
      task("a", { dataClass: "public" }),
      task("b", { dataClass: "public" }),
      task("c", { dataClass: "public" }),
    ],
    [pool("limited", { requestsPerMinute: 1, remainingRequests: 3 })],
    3,
  );
  assert.deepEqual(
    result.waves.map((wave) => wave.length),
    [1, 1, 1],
  );
});

test("fails closed on CPU/resource block", () => {
  const result = plan([task("a")], [pool("free")], 8, {
    capacity: { blocked: true, effectiveMaxConcurrent: 8 },
  });
  assert.equal(result.authorizedSlots, 0);
  assert.equal(result.blocked.a, "LICENSE_OR_RESOURCE_BLOCKED");
});

test("rejects aliases that would bypass file-scope mutual exclusion", () => {
  for (const path of [".", "src/", "src//main.js", "src/./main.js"]) {
    assert.throws(
      () => plan([task("a", { paths: [path] })], []),
      /INVALID_HYPERSPEED_PLAN/,
    );
  }
});

test("rejects duplicate ids, missing dependencies, cycles and unsafe scopes", () => {
  assert.throws(
    () => plan([task("a"), task("a")], []),
    /INVALID_HYPERSPEED_PLAN/,
  );
  assert.throws(
    () => plan([task("a", { dependsOn: ["z"] })], []),
    /INVALID_HYPERSPEED_PLAN/,
  );
  assert.throws(
    () =>
      plan(
        [task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] })],
        [],
      ),
    /HYPERSPEED_DEPENDENCY_CYCLE/,
  );
  assert.throws(
    () => plan([task("a", { paths: ["../../etc/secret"] })], []),
    /INVALID_HYPERSPEED_PLAN/,
  );
});

test("flexible tasks do not consume the only pool available to other tasks", () => {
  const result = plan(
    [
      task("flexible", { priority: 100, dataClass: "public" }),
      task("specialist", { kind: "review", dataClass: "public" }),
    ],
    [
      pool("a-shared", {
        kinds: ["code", "review"],
        remainingRequests: 1,
        requestsPerMinute: 1,
      }),
      pool("b-code", {
        kinds: ["code"],
        remainingRequests: 1,
        requestsPerMinute: 1,
      }),
    ],
    2,
  );
  assert.equal(result.waves.length, 1);
  assert.equal(result.scheduledCount, 2);
  assert.deepEqual(
    result.waves[0].map(({ taskId, modelPool }) => [taskId, modelPool]),
    [
      ["flexible", "b-code"],
      ["specialist", "a-shared"],
    ],
  );
});

test("equal priority favors the longest downstream chain", () => {
  const result = plan(
    [
      task("independent", { estimateMinutes: 30, dataClass: "public" }),
      task("root", { estimateMinutes: 5, dataClass: "public" }),
      task("dependent", {
        estimateMinutes: 40,
        dependsOn: ["root"],
        dataClass: "public",
      }),
    ],
    [pool("free")],
    1,
  );
  assert.deepEqual(
    result.waves.flat().map((item) => item.taskId),
    ["root", "dependent", "independent"],
  );
});

test("pool reassignment cannot route private work to a public-only pool", () => {
  const result = plan(
    [
      task("private", { priority: 100 }),
      task("review", { kind: "review", dataClass: "public" }),
    ],
    [
      pool("a-private", {
        canProcessPrivateCode: true,
        kinds: ["code", "review"],
        remainingRequests: 1,
        requestsPerMinute: 1,
      }),
      pool("b-public", {
        kinds: ["code"],
        remainingRequests: 1,
        requestsPerMinute: 1,
      }),
    ],
    2,
  );
  assert.equal(result.scheduledCount, 1);
  assert.equal(result.waves[0][0].modelPool, "a-private");
  assert.equal(result.blocked.review, "NO_ELIGIBLE_FREE_MODEL");
});

test("rejects coerced identifiers, costs, capacity and data classifications", () => {
  for (const id of [12, true, ["a"], null, undefined]) {
    assert.throws(() => plan([task(id)], []), /INVALID_HYPERSPEED_PLAN/);
    assert.throws(
      () => plan([task("a")], [pool(id)]),
      /INVALID_HYPERSPEED_PLAN/,
    );
  }
  for (const slots of ["4", Infinity, NaN, -1, 1.5, null, undefined]) {
    assert.throws(
      () =>
        plan([task("a")], [], slots, {
          capacity: { blocked: false, effectiveMaxConcurrent: slots },
        }),
      /INVALID_HYPERSPEED_PLAN/,
    );
  }
  for (const unitCostUsd of ["0", null, Infinity, NaN, -1]) {
    assert.throws(
      () => plan([task("a")], [pool("p", { enabled: false, unitCostUsd })]),
      /INVALID_HYPERSPEED_PLAN/,
    );
  }
  assert.throws(
    () => plan([task("a", { dataClass: "unknown" })], []),
    /INVALID_HYPERSPEED_PLAN/,
  );
  assert.throws(
    () => plan([task("a")], [], 1, { allowLocal: "false" }),
    /INVALID_HYPERSPEED_PLAN/,
  );
});

test("case-insensitive aliases cannot run together", () => {
  const result = plan(
    [
      task("a", { paths: ["Src/Module"], dataClass: "public" }),
      task("b", { paths: ["src/module/index.js"], dataClass: "public" }),
    ],
    [pool("free")],
  );
  assert.deepEqual(
    result.waves.map((wave) => wave.length),
    [1, 1],
  );
  assert.throws(
    () => plan([task("a", { paths: ["src/file."] })], []),
    /INVALID_HYPERSPEED_PLAN/,
  );
});

test("every blocked task has its own reason even for inherited object names", () => {
  const result = plan(
    [
      task("root"),
      task("constructor", { dependsOn: ["root"] }),
      task("toString", { dependsOn: ["root"] }),
    ],
    [],
  );
  assert.equal(result.scheduledCount, 0);
  for (const name of ["constructor", "toString"]) {
    assert.ok(Object.hasOwn(result.blocked, name));
    assert.equal(result.blocked[name], "DEPENDENCY_WAIT");
  }
  const blocked = plan([task("a")], [], 0);
  assert.equal(blocked.scheduledCount, 0);
  assert.equal(blocked.logicalAgentCount, 1);
});

test("live occupied slots are excluded from additional modeled work", () => {
  const tasks = [
    task("a", { dataClass: "public" }),
    task("b", { dataClass: "public" }),
    task("c", { dataClass: "public" }),
  ];
  const pools = [pool("free")];
  const occupied = plan(tasks, pools, 2, {
    capacity: { blocked: false, effectiveMaxConcurrent: 2, activeJobs: 2 },
  });
  assert.equal(occupied.authorizedSlots, 2);
  assert.equal(occupied.availableSlots, 0);
  assert.equal(occupied.activeJobsObserved, true);
  assert.equal(occupied.scheduledCount, 0);
  assert.equal(occupied.blocked.a, "ACTIVE_JOBS_OCCUPY_CAPACITY");
  const partial = plan(tasks, pools, 3, {
    capacity: { blocked: false, effectiveMaxConcurrent: 3, activeJobs: 2 },
  });
  assert.equal(partial.availableSlots, 1);
  assert.deepEqual(
    partial.waves.map((wave) => wave.length),
    [1, 1, 1],
  );
});

test("overcommitted and malformed live capacity cannot create free slots", () => {
  const tasks = [task("a", { dataClass: "public" })];
  const pools = [pool("free")];
  const over = plan(tasks, pools, 1, {
    capacity: { blocked: false, effectiveMaxConcurrent: 1, activeJobs: 3 },
  });
  assert.equal(over.availableSlots, 0);
  assert.equal(over.scheduledCount, 0);
  for (const activeJobs of [null, "1", -1, 0.5, NaN, Infinity]) {
    assert.throws(
      () =>
        plan(tasks, pools, 1, {
          capacity: { blocked: false, effectiveMaxConcurrent: 1, activeJobs },
        }),
      /INVALID_HYPERSPEED_PLAN/,
    );
  }
  const legacy = plan(tasks, pools, 1);
  assert.equal(legacy.activeJobsObserved, false);
  assert.equal(legacy.modeledOnly, true);
});
