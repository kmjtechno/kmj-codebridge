import test from "node:test";
import assert from "node:assert/strict";
import {
  independentReviewExecutionTest,
  runIndependentReview,
} from "../src/independent-review-execution.js";

const HEAD = "a".repeat(40);
const NOW = 1790000000000;
function fixture() {
  return {
    ci: {
      complete: true,
      head: HEAD,
      observedAt: NOW,
      required: [{ name: "verify", producerId: 8 }],
      runs: [
        {
          name: "verify",
          producerId: 8,
          head: HEAD,
          status: "completed",
          conclusion: "success",
        },
      ],
    },
  };
}

test("exact required checks must be fresh and producer-bound", () => {
  const { checks } = independentReviewExecutionTest;
  assert.equal(checks(fixture(), HEAD, NOW), true);
  for (const mutate of [
    (f) => (f.ci.complete = false),
    (f) => (f.ci.required = []),
    (f) => (f.ci.runs[0].head = "b".repeat(40)),
    (f) => (f.ci.runs[0].producerId = 9),
    (f) => (f.ci.runs[0].conclusion = "failure"),
    (f) => (f.ci.runs[0].status = "in_progress"),
    (f) => f.ci.runs.push(f.ci.runs[0]),
    (f) => (f.ci.observedAt = NOW - 120001),
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal(checks(f, HEAD, NOW), false);
  }
});

test("no unverified enrollment may invoke execution or approval", async () => {
  const forbidden = async () => {
    assert.fail("unverified adapter invoked");
  };
  const result = await runIndependentReview({
    repositoryPath: "/invalid",
    journalDirectory: "/invalid",
    observe: async () => ({ enrollment: { enabled: false } }),
    execute: forbidden,
    submit: forbidden,
    readback: forbidden,
  });
  assert.equal(result.state, "REVIEW_ADMISSION_OR_EXECUTION_BLOCKED");
  assert.equal(result.mergeAuthorized, false);
  assert.equal(result.deploymentAuthorized, false);
});

test("missing independent host callbacks fail closed", async () => {
  await assert.rejects(
    runIndependentReview({}),
    /REVIEW_HOST_ADAPTER_REQUIRED/,
  );
});
