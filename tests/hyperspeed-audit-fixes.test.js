import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  buildEntitlementPayload,
  detectOrphanAndDeadlockTasks,
  evaluateHyperSpeedConcurrency,
  executeHyperSpeedWaves,
  scheduleHyperSpeedDagWaves,
} from "../src/hyperspeed-parallel-executor.js";

const NOW_MS = Date.parse("2027-01-01T12:00:00Z");

function makeSignedEntitlement(overrides = {}) {
  const base = {
    agentId: "kmj-codebridge-elite",
    project: "kmj-codebridge",
    planTier: "owner-hyperspeed",
    maxConcurrentSlots: 16,
    expiresAt: "2027-06-01T12:00:00Z",
    ...overrides,
  };
  const payload = buildEntitlementPayload(base);
  const payloadSha256 = crypto
    .createHash("sha256")
    .update(payload)
    .digest("hex");
  return {
    ...base,
    payloadSha256,
    signature: `valid-sig:${payloadSha256}`,
  };
}

const ELITE_IDLE_HARDWARE = {
  cpuCount: 16,
  loadOne: 0.52,
  totalMemoryBytes: 32622997504,
  freeMemoryBytes: 26700000000,
  freeDiskBytes: 822700000000,
};

test("Adaptive hardware cap unlocks 16 slots when ELITE has headroom", () => {
  const entitlement = makeSignedEntitlement({ maxConcurrentSlots: 16 });
  const idle = evaluateHyperSpeedConcurrency({
    entitlement,
    verifySignature: () => true,
    hardware: ELITE_IDLE_HARDWARE,
    nowMs: NOW_MS,
  });
  assert.equal(idle.hardwareCap, 16);
  assert.equal(idle.effectiveMaxConcurrent, 16);
  assert.equal(idle.constrained, false);
  assert.equal(idle.blocked, false);

  const moderateLoad = evaluateHyperSpeedConcurrency({
    entitlement,
    verifySignature: () => true,
    hardware: { ...ELITE_IDLE_HARDWARE, loadOne: 12 },
    nowMs: NOW_MS,
  });
  assert.equal(moderateLoad.hardwareCap, 8);
  assert.equal(moderateLoad.effectiveMaxConcurrent, 8);
  assert.equal(moderateLoad.constrained, false);
});

test("Case-insensitive path normalization prevents lock races", () => {
  const plan = scheduleHyperSpeedDagWaves(
    [
      { id: "a", priority: 50, paths: ["src/Agent.js"] },
      { id: "b", priority: 50, paths: ["./SRC/agent.js"] },
      { id: "c", priority: 50, paths: ["src/other.js"] },
    ],
    4,
  );
  assert.deepEqual(plan.waves, [["a", "c"], ["b"]]);
});

test("Critical-path tie-breaking schedules deeper chains first", () => {
  const plan = scheduleHyperSpeedDagWaves(
    [
      { id: "a-leaf", priority: 50, paths: ["src/leaf.js"] },
      { id: "z-root", priority: 50, paths: ["src/root.js"] },
      {
        id: "z-mid",
        priority: 50,
        paths: ["src/mid.js"],
        dependsOn: ["z-root"],
      },
      {
        id: "z-end",
        priority: 50,
        paths: ["src/end.js"],
        dependsOn: ["z-mid"],
      },
    ],
    1,
  );
  assert.deepEqual(plan.waves, [["z-root"], ["z-mid"], ["a-leaf"], ["z-end"]]);
});

test("detectOrphanAndDeadlockTasks catches mutual deadlock cycles", () => {
  const health = detectOrphanAndDeadlockTasks(
    [
      {
        taskId: "t-a",
        leaseExpiresAt: "2027-01-01T12:30:00Z",
        lastHeartbeatAt: "2027-01-01T11:59:00Z",
        waitingOnTaskIds: ["t-b"],
      },
      {
        taskId: "t-b",
        leaseExpiresAt: "2027-01-01T12:30:00Z",
        lastHeartbeatAt: "2027-01-01T11:59:00Z",
        waitingOnTaskIds: ["t-c"],
      },
      {
        taskId: "t-c",
        leaseExpiresAt: "2027-01-01T12:30:00Z",
        lastHeartbeatAt: "2027-01-01T11:59:00Z",
        waitingOnTaskIds: ["t-a"],
      },
    ],
    { nowMs: NOW_MS },
  );

  assert.equal(health.healthy, false);
  assert.equal(health.orphans.length, 0);
  assert.equal(health.deadlocks.length, 3);
  for (const item of health.deadlocks) {
    assert.equal(item.reason, "MUTUAL_DEADLOCK_CYCLE");
    assert.equal(item.action, "BREAK_AND_FAIL_SAFE");
    assert.deepEqual(item.cycle, ["t-a", "t-b", "t-c"]);
  }
});

test("executeHyperSpeedWaves runs in parallel and skips failed deps", async () => {
  const active = new Set();
  let peakParallel = 0;

  const receipt = await executeHyperSpeedWaves(
    [
      { id: "w1-ok", priority: 90, paths: ["src/ok.js"] },
      { id: "w1-fail", priority: 80, paths: ["src/fail.js"] },
      {
        id: "w2-ok",
        priority: 70,
        paths: ["src/after-ok.js"],
        dependsOn: ["w1-ok"],
      },
      {
        id: "w2-skip",
        priority: 60,
        paths: ["src/after-fail.js"],
        dependsOn: ["w1-fail"],
      },
    ],
    async (task) => {
      active.add(task.id);
      peakParallel = Math.max(peakParallel, active.size);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active.delete(task.id);
      if (task.id === "w1-fail") {
        throw new Error("simulated-failure");
      }
      return `done:${task.id}`;
    },
    { maxConcurrent: 4 },
  );

  assert.equal(peakParallel, 2);
  assert.deepEqual(receipt.succeeded, ["w1-ok", "w2-ok"]);
  assert.deepEqual(receipt.failed, ["w1-fail"]);
  assert.deepEqual(receipt.skipped, ["w2-skip"]);
  const skipResult = receipt.results.find((r) => r.taskId === "w2-skip");
  assert.equal(skipResult.reason, "UPSTREAM_DEPENDENCY_FAILED");
  assert.deepEqual(skipResult.failedDependencies, ["w1-fail"]);
});

test("executeHyperSpeedWaves honors AbortSignal between waves", async () => {
  const controller = new AbortController();
  const receipt = await executeHyperSpeedWaves(
    [
      { id: "first", priority: 90, paths: ["src/a.js"] },
      { id: "second", priority: 80, paths: ["src/b.js"], dependsOn: ["first"] },
    ],
    async (task) => {
      controller.abort();
      return task.id;
    },
    { maxConcurrent: 2, signal: controller.signal },
  );

  assert.equal(receipt.aborted, true);
  assert.deepEqual(receipt.succeeded, ["first"]);
  assert.deepEqual(receipt.skipped, ["second"]);
  const abortedResult = receipt.results.find((r) => r.taskId === "second");
  assert.equal(abortedResult.reason, "ABORTED");
});
