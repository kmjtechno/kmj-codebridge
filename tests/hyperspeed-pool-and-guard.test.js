import test from "node:test";
import assert from "node:assert/strict";
import {
  HyperspeedWorktreePool,
  MAX_CI_SELF_HEAL_ITERATIONS,
  computeSafeWorkerBudget,
  planBrowserQaSplit,
  renderSystemdSlices,
  routeHybridModelTask,
} from "../src/hyperspeed-pool-and-guard.js";

test("computeSafeWorkerBudget sizes KMJ-elite 16c/24.24GiB safely", () => {
  const budget = computeSafeWorkerBudget({
    cpuCount: 16,
    freeMemoryBytes: 26_032_508_928,
  });
  assert.equal(budget.ciBurstCpus, 12);
  assert.equal(budget.prodSlackCpus, 4);
  assert.equal(budget.ciCpuQuotaPercent, 1200);
  assert.equal(budget.maxHeavyWorkers, 4);
  assert.equal(budget.maxLightWorkers, 9);
  assert.ok(budget.maxPoolSize <= 10);

  assert.throws(() => computeSafeWorkerBudget({ cpuCount: 1 }), {
    code: "HYPERSPEED_CPU_COUNT_INVALID",
  });
});

test("renderSystemdSlices emits cgroup v2 prod, ci, and qa slices", () => {
  const slices = renderSystemdSlices({ cpuCount: 16 });
  assert.match(slices["prod.slice"], /CPUWeight=1000/);
  assert.match(slices["prod.slice"], /MemoryLow=8G/);
  assert.match(slices["ci.slice"], /CPUQuota=1200%/);
  assert.match(slices["ci.slice"], /CPUQuotaPeriodSec=10ms/);
  assert.match(slices["ci.slice"], /MemoryMax=16G/);
  assert.match(slices["qa-browser.slice"], /MemoryMax=6G/);

  assert.throws(
    () => renderSystemdSlices({ ciMemoryHighGiB: 16, ciMemoryMaxGiB: 12 }),
    { code: "HYPERSPEED_MEMORY_SLICE_INVALID" },
  );
});

test("HyperspeedWorktreePool enforces disjoint path leases and reaping", () => {
  let nowMs = 1_700_000_000_000;
  let seq = 0;
  const pool = new HyperspeedWorktreePool({
    maxPoolSize: 4,
    now: () => nowMs,
    idFactory: () => `id00000${++seq}`,
  });
  pool.prewarm(2);
  assert.equal(pool.snapshot().warm, 2);

  const a = pool.claim({ taskId: "task-1", paths: ["src/api"] });
  assert.equal(a.state, "assigned");
  assert.equal(a.port, 3101);

  assert.throws(
    () => pool.claim({ taskId: "task-2", paths: ["src/api/users.js"] }),
    { code: "HYPERSPEED_LEASE_CONFLICT" },
  );
  assert.throws(
    () => pool.claim({ taskId: "task-2", paths: ["../secrets"] }),
    { code: "HYPERSPEED_LEASE_PATH_INVALID" },
  );

  const b = pool.claim({ taskId: "task-2", paths: ["docs/roadmap.md"] });
  assert.equal(b.port, 3102);

  nowMs += 25 * 60 * 60 * 1000;
  const reaped = pool.reapStale({ olderThanHours: 24 });
  assert.equal(reaped.reapedCount, 2);
  assert.equal(pool.snapshot().warm, 2);

  const broken = pool.release(a.slotId, { healthy: false });
  assert.equal(broken.state, "broken");
  assert.deepEqual(broken.teardownOrder, ["SIGINT", "WAIT_5S", "SIGKILL"]);
});

test("routeHybridModelTask enforces ZDR, CPU trap guard, and retry cap", () => {
  const t0 = routeHybridModelTask({ taskKind: "lint" });
  assert.equal(t0.tier, "TIER_0_DETERMINISTIC");

  const t1Private = routeHybridModelTask({
    taskKind: "edit",
    repoVisibility: "private",
    attempt: 1,
    localCpuModel: "qwen3-4b-q4",
    localCpuTokPerSec: 18,
  });
  assert.equal(t1Private.tier, "TIER_1A_LOCAL_CPU");
  assert.equal(t1Private.zdrGuaranteed, true);

  const t2Esc = routeHybridModelTask({
    taskKind: "edit",
    repoVisibility: "private",
    attempt: 2,
  });
  assert.equal(t2Esc.tier, "TIER_2A_PRIVATE_ZDR_FRONTIER");
  assert.equal(t2Esc.escalated, true);

  assert.throws(
    () =>
      routeHybridModelTask({
        taskKind: "edit",
        repoVisibility: "private",
        preferredProvider: "gemini-free",
      }),
    { code: "HYPERSPEED_PRIVATE_CODE_ZDR_VIOLATION" },
  );

  assert.throws(
    () =>
      routeHybridModelTask({
        taskKind: "edit",
        repoVisibility: "private",
        localCpuModel: "qwen2.5-coder-32b",
        localCpuTokPerSec: 3.5,
      }),
    { code: "HYPERSPEED_CPU_DENSE_MODEL_TRAP" },
  );

  assert.throws(
    () =>
      routeHybridModelTask({
        taskKind: "ci_fix",
        attempt: MAX_CI_SELF_HEAL_ITERATIONS + 1,
      }),
    { code: "HYPERSPEED_RETRY_BUDGET_EXCEEDED" },
  );
});

test("planBrowserQaSplit caps Chromium CDP pipe and Lightpanda cleanly", () => {
  const qa = planBrowserQaSplit({
    qaMemoryBudgetGiB: 6,
    domSmokeJobs: 30,
    visualE2eJobs: 10,
  });
  assert.equal(qa.chromiumPipeWorkers, 6);
  assert.equal(qa.lightpandaDomWorkers, 30);
  assert.equal(qa.openTcpDebugPorts, 0);
});
