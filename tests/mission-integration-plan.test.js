import assert from "node:assert/strict";
import test from "node:test";
import {
  missionCandidateNext,
  missionLocalPreflight,
  planMissionIntegration,
} from "../src/mission-integration-plan.js";

const base = "a".repeat(40);
const head = "b".repeat(40);
const digest = "c".repeat(64);
const repository = "kmjtechno/kmj-codebridge";
const patch = (path) => ({
  path,
  task: "qa",
  head,
  mode: "100644",
  before: base,
  current: base,
  currentMode: "100644",
  after: head,
});
const input = (patches) => ({
  mission: "one-pass",
  repository,
  base,
  policyDigest: digest,
  allowedPaths: ["src/a.js", "tests/a.test.js"],
  patches,
});

test("mission branch and candidate identity are deterministic", () => {
  const files = [patch("src/a.js"), patch("tests/a.test.js")];
  const first = planMissionIntegration(input(files));
  const second = planMissionIntegration(input([...files].reverse()));
  assert.deepEqual(first, second);
  assert.equal(first.requiredFullCi, true);
  assert.equal(first.mergeAuthorized, false);
  const changed = planMissionIntegration(
    input([{ ...files[0], after: "d".repeat(40) }]),
  );
  assert.equal(changed.branch, first.branch);
  assert.notEqual(changed.candidateDigest, first.candidateDigest);
});

test("conflicts, stale base and out-of-scope paths fail closed", () => {
  const file = patch("src/a.js");
  assert.throws(
    () => planMissionIntegration(input([file, file])),
    /MISSION_INTEGRATION_CONFLICT/,
  );
  for (const invalid of [
    { ...file, current: "d".repeat(40) },
    { ...file, currentMode: "100755" },
    { ...file, path: "../src/a.js" },
    { ...file, path: "src/other.js" },
  ]) {
    assert.throws(
      () => planMissionIntegration(input([invalid])),
      /MISSION_INTEGRATION_PATCH_UNVERIFIED/,
    );
  }
});

test("create-only blobs require an absent old identity", () => {
  const file = {
    ...patch("src/a.js"),
    before: null,
    current: null,
    currentMode: null,
  };
  assert.equal(planMissionIntegration(input([file])).files[0].before, null);
  assert.throws(
    () => planMissionIntegration(input([{ ...file, current: base }])),
    /MISSION_INTEGRATION_PATCH_UNVERIFIED/,
  );
});

test("CI and review wait do not block independent ready work", () => {
  const candidate = {
    repository,
    base,
    head,
    number: 42,
    policyDigest: digest,
  };
  const observed = {
    ...candidate,
    at: 1000,
    complete: true,
    currentMain: base,
    ci: "green",
    requiredChecksVerified: true,
    exactIndependentReview: true,
    mergeable: "clean",
  };
  const next = (changes) =>
    missionCandidateNext({
      candidate,
      observed: { ...observed, ...changes },
      now: 1000,
    });
  for (const [changes, expected] of [
    [{ ci: "pending" }, "WAIT_CI_CONTINUE_INDEPENDENT_WORK"],
    [{ ci: "failed" }, "REPAIR_SAME_BRANCH"],
    [
      { ci: "green", requiredChecksVerified: false },
      "WAIT_CI_CONTINUE_INDEPENDENT_WORK",
    ],
    [
      { exactIndependentReview: false },
      "WAIT_REVIEW_CONTINUE_INDEPENDENT_WORK",
    ],
    [{ currentMain: head }, "REFRESH_BASE_AND_REVERIFY"],
    [{ head: base }, "REFRESH_EXACT_EVIDENCE"],
    [{ policyDigest: "d".repeat(64) }, "REFRESH_EXACT_EVIDENCE"],
    [{ complete: false }, "REFRESH_EXACT_EVIDENCE"],
    [{ closed: true }, "RECONCILE_CLOSED_PR"],
    [{}, "READY_FOR_PROTECTED_MERGE_RECHECK"],
  ]) {
    const result = next(changes);
    assert.equal(result.state, expected);
    assert.equal(result.independentWorkAllowed, true);
    assert.equal(result.mergeAuthorized, false);
    assert.equal(result.deploymentAuthorized, false);
  }
  assert.equal(
    missionCandidateNext({ candidate, observed, now: 121001 }).state,
    "REFRESH_EXACT_EVIDENCE",
  );
});

test("preflight never treats unknown dependency impact as a targeted pass", () => {
  const selected = missionLocalPreflight([
    "tests/a.test.js",
    "tests/b.test.js",
  ]);
  assert.deepEqual(selected.args, [
    "--test",
    "tests/a.test.js",
    "tests/b.test.js",
  ]);
  assert.equal(selected.mode, "TARGETED_ADVISORY");
  assert.equal(selected.requiredFullCi, true);
  assert.equal(selected.reusablePassReceipt, false);
  for (const paths of [
    ["src/a.js"],
    ["package-lock.json"],
    ["tests/a.test.js", ".github/workflows/ci.yml"],
    ["tests/helper.js"],
  ]) {
    assert.equal(missionLocalPreflight(paths).mode, "FULL_LOCAL_REQUIRED");
  }
  assert.throws(
    () => missionLocalPreflight(["../tests/a.test.js"]),
    /MISSION_PREFLIGHT_PATHS_INVALID/,
  );
});

test("independent patches cannot produce a nonportable candidate tree", () => {
  for (const allowedPaths of [
    ["src/A.js", "src/a.js"],
    ["src/Lib/a.js", "src/lib/b.js"],
    ["src/module.js", "src/module.js/child.js"],
  ]) {
    const patches = allowedPaths.map((file) => patch(file));
    for (const order of [patches, [...patches].reverse()]) {
      assert.throws(
        () => planMissionIntegration({ ...input(order), allowedPaths }),
        /MISSION_INTEGRATION_PATH_COLLISION/,
      );
    }
  }
  const allowedPaths = ["src/lib/a.js", "src/lib/b.js"];
  const patches = allowedPaths.map((file) => patch(file));
  assert.equal(
    planMissionIntegration({ ...input(patches), allowedPaths }).files.length,
    2,
  );
});

test("Windows aliases and reserved devices cannot enter an integrated candidate", () => {
  for (const file of [
    "src/app.js.",
    "src/lib./app.js",
    "src/CON.js",
    "src/aux/child.js",
    "src/LPT1.txt",
    "src/.Git/config",
  ]) {
    assert.throws(
      () =>
        planMissionIntegration({
          ...input([patch(file)]),
          allowedPaths: [file],
        }),
      /MISSION_INTEGRATION_INPUT_INVALID/,
    );
    assert.throws(
      () => missionLocalPreflight([file]),
      /MISSION_PREFLIGHT_PATHS_INVALID/,
    );
  }
  assert.equal(
    planMissionIntegration(input([patch("src/a.js")])).files.length,
    1,
  );
});
