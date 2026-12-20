import test from "node:test";
import assert from "node:assert/strict";
import { planHyperSpeed } from "../src/hyperspeed-plan.js";

test("64-task waves preserve priority and pool ordering", () => {
  const tasks = Array.from({ length: 64 }, (_, i) => ({
    id: `task-${String(i).padStart(2, "0")}`,
    kind: "code",
    estimateMinutes: 12,
    priority: 100 - i,
    dependsOn: [],
    paths: [`src/task-${i}`],
    dataClass: "private",
  })).reverse();
  const pools = Array.from({ length: 12 }, (_, i) => ({
    id: `pool-${String(i).padStart(2, "0")}`,
    kinds: ["code"],
    enabled: true,
    unitCostUsd: 0,
    remainingRequests: 100,
    requestsPerMinute: 1,
    mode: "cloud",
    canProcessPrivateCode: true,
    quotaVerified: true,
  }));
  for (const slots of [1, 5, 10]) {
    const plan = planHyperSpeed({
      tasks,
      pools,
      capacity: { blocked: false, effectiveMaxConcurrent: slots },
    });
    assert.equal(plan.scheduledCount, 64);
    assert.equal(plan.waves.length, Math.ceil(64 / slots));
    assert.ok(plan.waves.every((wave) => wave.length <= slots));
    assert.deepEqual(
      plan.waves.flat().map((item) => item.taskId),
      tasks.map((task) => task.id).reverse(),
    );
    for (const wave of plan.waves) {
      const usedPools = new Set(wave.map((item) => item.modelPool));
      assert.equal(usedPools.size, wave.length);
      assert.ok(wave.every((item) => item.quotaConfirmedByPlatform === false));
    }
    assert.equal(plan.modeledOnly, true);
    assert.equal(plan.quotaEntitlementsVerified, false);
    assert.deepEqual(plan.blocked, {});
  }
});
