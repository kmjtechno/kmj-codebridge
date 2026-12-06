import test from "node:test";
import assert from "node:assert/strict";
import { localFeedbackPlan } from "../scripts/fast-feedback.js";

const fixture = {
  lock: "lock-a",
  manifest: "manifest-a",
  ignore: "ignore-a",
  nodeVersion: "v24.0.0",
  platform: "linux",
  arch: "x64",
};

test("local feedback reuses content cache only for the same toolchain inputs", () => {
  const plan = localFeedbackPlan(fixture);
  assert.equal(plan.cached, true);
  assert.ok(plan.args.includes("--check"));
  assert.ok(plan.args.includes("--cache"));
  assert.ok(plan.args.includes("content"));
  assert.ok(!plan.args.includes("--write"));
  assert.match(plan.cacheKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(localFeedbackPlan(fixture), plan);
  for (const key of Object.keys(fixture)) {
    assert.notEqual(
      localFeedbackPlan({ ...fixture, [key]: fixture[key] + "-b" }).cacheKey,
      plan.cacheKey,
    );
  }
});

test("cold and CI feedback never enable or use a cache path", () => {
  for (const override of [{ ci: true }, { cold: true }]) {
    const plan = localFeedbackPlan({ ...fixture, ...override });
    assert.equal(plan.cached, false);
    assert.ok(!plan.args.includes("--cache"));
    assert.ok(!plan.args.includes("--cache-location"));
    assert.ok(plan.args.includes("--check"));
  }
});
