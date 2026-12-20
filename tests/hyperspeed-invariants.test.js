import test from "node:test";
import assert from "node:assert/strict";
import { planHyperSpeed } from "../src/hyperspeed-plan.js";

function scenario(seed) {
  let state = seed;
  const next = (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
  const tasks = Array.from({ length: 12 }, (_, i) => ({
    id: "t" + i,
    kind: ["code", "test", "review"][next(3)],
    priority: next(101),
    estimateMinutes: next(40) + 1,
    paths: ["scope" + next(6)],
    dependsOn: i > 0 && next(3) === 0 ? ["t" + next(i)] : [],
    dataClass: next(2) ? "private" : "public",
  }));
  const pools = [
    {
      id: "public",
      kinds: ["code", "test"],
      enabled: true,
      unitCostUsd: 0,
      remainingRequests: next(8),
      requestsPerMinute: next(3) + 1,
      mode: "cloud",
      canProcessPrivateCode: false,
      quotaVerified: true,
    },
    {
      id: "private",
      kinds: ["code", "test", "review"],
      enabled: true,
      unitCostUsd: 0,
      remainingRequests: next(8),
      requestsPerMinute: next(3) + 1,
      mode: "cloud",
      canProcessPrivateCode: true,
      quotaVerified: true,
    },
    {
      id: "local",
      kinds: ["code", "test", "review"],
      enabled: true,
      unitCostUsd: 0,
      remainingRequests: 100,
      requestsPerMinute: 100,
      mode: "local",
      canProcessPrivateCode: true,
      quotaVerified: true,
    },
  ];
  return {
    tasks,
    pools,
    capacity: { effectiveMaxConcurrent: next(5) + 1, blocked: false },
  };
}

test("seeded hyperspeed plans preserve dependency, scope and quota invariants", () => {
  for (let seed = 1; seed <= 128; seed += 1) {
    const input = scenario(seed);
    const result = planHyperSpeed(input);
    assert.deepEqual(result, planHyperSpeed(input), "deterministic plan");
    const tasks = new Map(input.tasks.map((task) => [task.id, task]));
    const pools = new Map(input.pools.map((pool) => [pool.id, pool]));
    const done = new Set();
    const usage = new Map();
    for (const wave of result.waves) {
      const paths = new Set();
      const waveUsage = new Map();
      assert.ok(wave.length <= input.capacity.effectiveMaxConcurrent);
      for (const item of wave) {
        const task = tasks.get(item.taskId);
        const pool = pools.get(item.modelPool);
        assert.ok(task && pool);
        assert.ok(!done.has(task.id));
        assert.ok(task.dependsOn.every((id) => done.has(id)));
        assert.ok(!paths.has(task.paths[0]));
        paths.add(task.paths[0]);
        assert.equal(pool.mode, "cloud");
        assert.equal(pool.unitCostUsd, 0);
        assert.ok(pool.kinds.includes(task.kind));
        assert.ok(task.dataClass === "public" || pool.canProcessPrivateCode);
        assert.equal(item.quotaConfirmedByPlatform, false);
        usage.set(pool.id, (usage.get(pool.id) ?? 0) + 1);
        waveUsage.set(pool.id, (waveUsage.get(pool.id) ?? 0) + 1);
        assert.ok(usage.get(pool.id) <= pool.remainingRequests);
        assert.ok(waveUsage.get(pool.id) <= pool.requestsPerMinute);
      }
      for (const item of wave) done.add(item.taskId);
    }
    assert.equal(result.scheduledCount, done.size);
    for (const task of input.tasks) {
      assert.equal(Object.hasOwn(result.blocked, task.id), !done.has(task.id));
    }
    assert.equal(result.modeledOnly, true);
    assert.equal(result.quotaEntitlementsVerified, false);
  }
});
