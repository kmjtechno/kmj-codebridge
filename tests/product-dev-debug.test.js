import test from "node:test";
import assert from "node:assert/strict";
import {
  buildProductDebugPlan,
  KMJ_PRODUCT_DEBUG_PROFILES,
  redactDebugLines,
  redactDebugText,
} from "../src/product-dev-debug.js";

test("builds guarded dev debug plans for every enrolled KMJ product", () => {
  const products = Object.keys(KMJ_PRODUCT_DEBUG_PROFILES);
  assert.equal(products.length, 8);
  for (const id of products) {
    const plan = buildProductDebugPlan(id);
    assert.equal(plan.schema, "KMJ_PRODUCT_DEV_DEBUG_PLAN_V1");
    assert.equal(plan.productId, id);
    assert.equal(plan.mode, "DEV_DIAGNOSTIC_ONLY");
    assert.equal(plan.isolatedWorktreeRequired, false);
    assert.equal(plan.productionMutationAllowed, false);
    assert.equal(plan.secretAccessAllowed, false);
    assert.ok(plan.runtimeChecks.length > 0);
    assert.ok(plan.logSources.length > 0);
  }
});

test("requires isolated worktree when an allowlisted debug gate is selected", () => {
  const plan = buildProductDebugPlan("kmj-main-platform", {
    includeLogs: false,
    isolatedGate: "php_test",
  });
  assert.equal(plan.isolatedWorktreeRequired, true);
  assert.equal(plan.selectedGate, "php_test");
  assert.deepEqual(plan.logSources, []);
});

test("fails closed on unknown product or unapproved debug gate", () => {
  assert.throws(
    () => buildProductDebugPlan("unknown-product"),
    /UNSUPPORTED_KMJ_PRODUCT_DEBUG_PROFILE/,
  );
  assert.throws(
    () =>
      buildProductDebugPlan("kmj-codebridge", {
        isolatedGate: "deploy_prod",
      }),
    /UNSUPPORTED_PRODUCT_DEBUG_GATE/,
  );
});

test("redacts tokens, passwords, and bearer headers from debug logs", () => {
  const fakeGh = ["gh", "p_1234567890abcdef123456"].join("");
  const fakeKey = ["s", "k-1234567890abcdef12345"].join("");
  const sample = [
    "ERROR Authorization: Bearer supersecretvalue12345",
    `DB_PASSWORD=myTopSecretValue token=${fakeGh}`,
    "Normal stack frame at src/app.js:42",
  ];
  const result = redactDebugLines(sample, { maxLines: 10 });
  assert.equal(result.secretRedacted, true);
  assert.equal(result.truncated, false);
  assert.equal(result.lines.length, 3);
  const joined = result.lines.join("\n");
  assert.doesNotMatch(joined, /supersecretvalue12345|myTopSecretValue/);
  assert.equal(joined.includes(fakeGh), false);
  assert.match(joined, /Normal stack frame at src\/app\.js:42/);
  assert.equal(redactDebugText(`api_key=${fakeKey}`), "api_key=[REDACTED]");
});
