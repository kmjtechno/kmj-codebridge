import assert from "node:assert/strict";
import test from "node:test";
import { preflightPlan } from "../scripts/mission-preflight.js";

const base = "a".repeat(40);
const head = "b".repeat(40);
const plan = (changed, exists = () => true) =>
  preflightPlan({ base, head, changed, exists });

test("exact candidate preflight targets tests but never replaces required CI", () => {
  const selected = plan(["tests/a.test.js", "tests/b.test.js"]);
  assert.deepEqual(selected.args, [
    "--test",
    "--test-concurrency=2",
    "tests/a.test.js",
    "tests/b.test.js",
  ]);
  assert.equal(selected.requiredFullCi, true);
  assert.equal(selected.mergeAuthorized, false);
  assert.equal(selected.reusablePassReceipt, false);
});

test("deleted test, unknown source and large batch require full QA", () => {
  for (const selected of [
    plan(["tests/a.test.js"], () => false),
    plan(["src/a.js"]),
    plan(Array.from({ length: 101 }, (_, i) => "tests/" + i + ".test.js")),
  ]) {
    assert.equal(selected.mode, "FULL_LOCAL_REQUIRED");
    assert.deepEqual(selected.args, [
      "--test",
      "--test-concurrency=2",
      "tests/*.test.js",
    ]);
  }
  assert.throws(() => plan([]), /EMPTY_DIFF/);
  assert.throws(() => plan(["../tests/a.test.js"]), /PATHS_INVALID/);
});
