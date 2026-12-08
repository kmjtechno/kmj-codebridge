import test from "node:test";
import assert from "node:assert/strict";
import { resolveChatWorkspaceCheckpoint } from "../src/chat-workspace-continuity.js";
import { buildDevelopmentFlow } from "../src/development-flow.js";

const scope = { device: "d1", project: "p1", lane: "coding" };
const saved = {
  project: scope.project,
  lane: scope.lane,
  exists: true,
  revision: "a".repeat(64),
  objective: "Fix only the approved module",
  summary: "Work is not yet verified",
  decisions: ["Reuse the existing worker"],
  constraints: ["Do not modify the billing module"],
  evidence: ["Source review recorded; retest exact revision"],
  blockers: [],
  nextSteps: ["Verify the current revision"],
};
const ready = { taskTrackingAvailable: true, nextReadyTaskId: "task-1" };

function resume(value, progress = ready) {
  const { checkpoint } = resolveChatWorkspaceCheckpoint({
    compact: { ok: true, value },
    scope,
  });
  return buildDevelopmentFlow({ ...scope, checkpoint, progress });
}

test("resume preserves guidance without granting authority", () => {
  const flow = resume({ ...saved, ownerGrant: "NOT_A_GRANT" });
  assert.deepEqual(flow.roadmap.guidance, {
    status: "REPORTED_UNVERIFIED",
    decisions: saved.decisions,
    constraints: saved.constraints,
    evidence: saved.evidence,
  });
  assert.equal(flow.roadmap.reportedNotVerified, true);
  assert.equal(flow.work.releaseVerified, false);
  assert.equal(flow.safety.ownerApprovalsRequired, true);
  assert.equal(JSON.stringify(flow).includes("NOT_A_GRANT"), false);
});

test("direct and gateway guidance agree, including empty lists", () => {
  const empty = { ...saved, decisions: [], constraints: [], evidence: [] };
  for (const value of [saved, empty]) {
    const direct = buildDevelopmentFlow({
      ...scope,
      checkpoint: value,
      progress: ready,
    });
    assert.deepEqual(resume(value).roadmap.guidance, direct.roadmap.guidance);
    assert.equal(direct.roadmap.guidance.status, "REPORTED_UNVERIFIED");
  }
});

test("incomplete or unsafe guidance requires review", () => {
  for (const mutation of [
    { constraints: undefined },
    { constraints: null },
    { constraints: Array(13).fill("x") },
    { constraints: ["x".repeat(201)] },
    { decisions: ["bad\nline"] },
    { evidence: ["token=fakefixturevalue"] },
    { evidence: ["https://example.invalid/private"] },
  ]) {
    const flow = resume({ ...saved, ...mutation });
    assert.equal(flow.roadmap.guidance.status, "INCOMPLETE_REVIEW_REQUIRED");
    assert.equal(flow.recommendedAction.code, "REVIEW_INCOMPLETE_GUIDANCE");
    assert.equal(flow.work.independentTaskCandidate, null);
    assert.doesNotMatch(
      JSON.stringify(flow),
      /fakefixturevalue|example\.invalid/,
    );
  }
});

test("legacy and foreign guidance remain unrecorded", () => {
  const old = { ...saved };
  delete old.decisions;
  delete old.constraints;
  delete old.evidence;
  assert.equal(resume(old).roadmap.guidance.status, "NOT_RECORDED");
  const foreign = resume({ ...saved, project: "other" });
  assert.equal(foreign.roadmap.guidance.status, "NOT_RECORDED");
  assert.deepEqual(foreign.roadmap.guidance.constraints, []);
});

test("blocked milestone offers a verify-only independent task", () => {
  const flow = resume({ ...saved, blockers: ["Owner approval outstanding"] });
  assert.equal(flow.recommendedAction.code, "REVIEW_REPORTED_BLOCKERS");
  assert.deepEqual(flow.work.independentTaskCandidate, {
    code: "VERIFY_INDEPENDENT_READY_TASK",
    source: "AUTHORIZED_PROJECT_TASK_JOURNAL",
    taskId: "task-1",
    scopeAndDependenciesMustBeVerified: true,
    executionAuthorized: false,
  });
  assert.equal(flow.safety.ownerApprovalsRequired, true);
  assert.equal(flow.work.releaseVerified, false);
  assert.equal(resume(saved).work.independentTaskCandidate, null);
  assert.equal(
    resume({ ...saved, blockers: ["Owner review"] }, null).work
      .independentTaskCandidate,
    null,
  );
});

test("explicit foreign device checkpoint is not restored through the gateway", () => {
  const flow = resume({ ...saved, device: "foreign-device" });
  assert.equal(flow.roadmap.status, "NO_SAVED_CHECKPOINT");
  assert.equal(flow.roadmap.objective, null);
  assert.equal(flow.roadmap.guidance.status, "NOT_RECORDED");
  assert.equal(
    resume({ ...saved, device: scope.device }).roadmap.objective,
    saved.objective,
  );
});

test("mission-bound resume revalidates the intended task rather than switching", () => {
  const missionBinding = {
    missionId: "11111111-1111-4111-8111-111111111111",
    taskId: "22222222-2222-4222-8222-222222222222",
    sourceSha: "a".repeat(40),
    policyDigest: "b".repeat(64),
  };
  const flow = resume({ ...saved, missionBinding });
  assert.deepEqual(flow.roadmap.missionBinding, missionBinding);
  assert.equal(flow.roadmap.missionBindingStatus, "REPORTED_REVERIFY_REQUIRED");
  assert.equal(flow.recommendedAction.code, "REVERIFY_BOUND_MISSION_CONTEXT");
  assert.equal(flow.recommendedAction.taskId, missionBinding.taskId);
  assert.equal(flow.work.releaseVerified, false);
  const blocked = resume({
    ...saved,
    missionBinding,
    blockers: ["Owner gate"],
  });
  assert.equal(blocked.work.independentTaskCandidate, null);
  const invalid = resume({
    ...saved,
    missionBinding: { ...missionBinding, ownerGrant: true },
  });
  assert.equal(invalid.roadmap.missionBindingStatus, "INVALID_REVIEW_REQUIRED");
  assert.equal(invalid.recommendedAction.code, "REVIEW_INCOMPLETE_GUIDANCE");
  assert.equal(invalid.work.independentTaskCandidate, null);
});
