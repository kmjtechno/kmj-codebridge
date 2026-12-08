import test from "node:test";
import assert from "node:assert/strict";
import {
  reviewMissionBinding,
  parseMissionBinding,
} from "../src/mission-context-binding.js";

const binding = Object.freeze({
  missionId: "11111111-1111-4111-8111-111111111111",
  taskId: "22222222-2222-4222-8222-222222222222",
  sourceSha: "a".repeat(40),
  policyDigest: "b".repeat(64),
});
const mission = {
  id: binding.missionId,
  project: "p1",
  tasks: [{ taskId: binding.taskId, state: "waiting" }],
};
const fixture = (patch = {}) => ({
  project: "p1",
  binding,
  mission,
  sourceBefore: binding.sourceSha,
  sourceAfter: binding.sourceSha,
  sourceDirty: false,
  policyCatalogDigest: binding.policyDigest,
  ...patch,
});

test("matching observations are advisory, never a grant or live proof", () => {
  const result = reviewMissionBinding(fixture());
  assert.equal(result.status, "REFERENCES_MATCH_REVIEW_ONLY");
  assert.equal(result.contextMatched, true);
  assert.equal(result.workAuthorized, false);
  assert.equal(result.ownerApprovalVerified, false);
  assert.equal(result.signedRuntimeVerified, false);
  assert.equal(result.policyCatalogNotOwnerGrant, true);
});

test("source drift, unstable observation, dirty worktree and policy change fail closed", () => {
  for (const [patch, status] of [
    [{ sourceBefore: null }, "SOURCE_UNVERIFIED"],
    [{ sourceAfter: "c".repeat(40) }, "SOURCE_UNVERIFIED"],
    [
      { sourceBefore: "c".repeat(40), sourceAfter: "c".repeat(40) },
      "SOURCE_DRIFT",
    ],
    [{ sourceDirty: true }, "WORKTREE_NOT_CLEAN"],
    [{ sourceDirty: null }, "WORKTREE_NOT_CLEAN"],
    [{ policyCatalogDigest: null }, "POLICY_CATALOG_UNVERIFIED"],
    [{ policyCatalogDigest: "c".repeat(64) }, "POLICY_CATALOG_CHANGED"],
  ]) {
    const result = reviewMissionBinding(fixture(patch));
    assert.equal(result.status, status);
    assert.equal(result.contextMatched, false);
    assert.equal(result.workAuthorized, false);
  }
});

test("foreign project, task, malformed reference and cancelled task cannot match", () => {
  for (const patch of [
    { project: "p2" },
    { mission: { ...mission, id: "other" } },
    { mission: { ...mission, tasks: [] } },
    { binding: { ...binding, taskId: "33333333-3333-4333-8333-333333333333" } },
  ]) {
    const result = reviewMissionBinding(fixture(patch));
    assert.equal(result.status, "MISSION_TASK_MISMATCH");
  }
  assert.equal(
    reviewMissionBinding(fixture({ binding: { ...binding, ownerGrant: true } }))
      .status,
    "INVALID_BINDING",
  );
  assert.equal(parseMissionBinding(binding)?.sourceSha, binding.sourceSha);
  for (const state of ["failed", "cancelled"]) {
    const result = reviewMissionBinding(
      fixture({
        mission: { ...mission, tasks: [{ taskId: binding.taskId, state }] },
      }),
    );
    assert.equal(result.status, "TASK_TERMINAL_REVIEW");
    assert.equal(result.workAuthorized, false);
  }
});

test("125 invalid source observations cannot synthesize authorization", () => {
  const candidates = [null, undefined, "x", "a".repeat(39), 1];
  for (const sourceBefore of candidates) {
    for (const sourceAfter of candidates) {
      for (const sourceDirty of candidates) {
        const result = reviewMissionBinding(
          fixture({ sourceBefore, sourceAfter, sourceDirty }),
        );
        assert.equal(result.workAuthorized, false);
        assert.equal(result.contextMatched, false);
      }
    }
  }
});
