import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  reserveIndependentReview,
  claimIndependentReviewDispatch,
  recordIndependentReviewReadback,
} from "../src/independent-review-journal.js";

const supported =
  process.platform === "linux" &&
  typeof process.getuid === "function" &&
  process.getuid() > 0;

function fixture(t) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "journal-")),
  );
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binding = {
    repositoryId: 1,
    number: 2,
    reviewerId: 3,
    head: "a".repeat(40),
    base: "b".repeat(40),
    policyDigest: "c".repeat(64),
    inputDigest: "d".repeat(64),
    outputDigest: "e".repeat(64),
  };
  const receipt = {
    reviewId: 4,
    repositoryId: 1,
    number: 2,
    reviewerId: 3,
    commit: binding.head,
    state: "APPROVED",
  };
  return { dir, binding, receipt };
}

test(
  "one create-only reservation even after policy or base changes",
  { skip: !supported },
  (t) => {
    const { dir, binding } = fixture(t);
    assert.equal(
      reserveIndependentReview(dir, binding).state,
      "RESERVED_NOT_SUBMITTED",
    );
    for (const change of [
      {},
      { base: "f".repeat(40) },
      { policyDigest: "f".repeat(64) },
    ]) {
      assert.equal(
        reserveIndependentReview(dir, { ...binding, ...change }).state,
        "EXISTING_RECONCILE_NO_REPLAY",
      );
    }
  },
);

test(
  "exact readback required; conflicting or missing receipt cannot clear fence",
  { skip: !supported },
  (t) => {
    const { dir, binding, receipt } = fixture(t);
    assert.throws(() => recordIndependentReviewReadback(dir, binding, receipt));
    reserveIndependentReview(dir, binding);
    assert.throws(() => recordIndependentReviewReadback(dir, binding, receipt));
    claimIndependentReviewDispatch(dir, binding);
    for (const change of [
      { reviewerId: 9 },
      { commit: "f".repeat(40) },
      { state: "COMMENTED" },
    ]) {
      assert.throws(() =>
        recordIndependentReviewReadback(dir, binding, {
          ...receipt,
          ...change,
        }),
      );
    }
    assert.equal(
      recordIndependentReviewReadback(dir, binding, receipt).state,
      "READBACK_RECORDED",
    );
    assert.equal(
      recordIndependentReviewReadback(dir, binding, receipt).state,
      "EXISTING_RECONCILE_NO_REPLAY",
    );
  },
);

test(
  "unsafe directory and interrupted intent remain blocked",
  { skip: !supported },
  (t) => {
    const { dir, binding, receipt } = fixture(t);
    fs.chmodSync(dir, 0o755);
    assert.throws(() => reserveIndependentReview(dir, binding));
    fs.chmodSync(dir, 0o700);
    const reservation = reserveIndependentReview(dir, binding);
    fs.truncateSync(path.join(dir, reservation.id + ".intent"), 0);
    assert.equal(
      reserveIndependentReview(dir, binding).state,
      "EXISTING_RECONCILE_NO_REPLAY",
    );
    assert.throws(() => recordIndependentReviewReadback(dir, binding, receipt));
  },
);

test(
  "dispatch fence is durable and refuses changed or repeated transactions",
  { skip: !supported },
  (t) => {
    const { dir, binding } = fixture(t);
    assert.throws(() => claimIndependentReviewDispatch(dir, binding));
    const reservation = reserveIndependentReview(dir, binding);
    assert.throws(() =>
      claimIndependentReviewDispatch(dir, {
        ...binding,
        outputDigest: "f".repeat(64),
      }),
    );
    assert.deepEqual(claimIndependentReviewDispatch(dir, binding), {
      id: reservation.id,
      state: "DISPATCH_CLAIMED",
    });
    assert.equal(
      claimIndependentReviewDispatch(dir, binding).state,
      "EXISTING_RECONCILE_NO_REPLAY",
    );
  },
);
