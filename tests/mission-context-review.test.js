import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createDispatcher } from "../src/tools.js";
import { JobRunner } from "../src/jobs.js";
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

test("real temporary Git repository provides read-only mission freshness proof", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-mission-review-"));
  const root = path.join(dir, "repo");
  const state = path.join(dir, "state");
  fs.mkdirSync(root);
  fs.mkdirSync(state);
  const runGit = (...args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
      },
    }).trim();
  execFileSync("git", ["init", "-q", root], { timeout: 5000 });
  fs.writeFileSync(path.join(root, "README.md"), "initial source\n");
  runGit("add", "--", "README.md");
  runGit(
    "-c",
    "user.name=KMJ CI",
    "-c",
    "user.email=ci@example.invalid",
    "commit",
    "-q",
    "-m",
    "initial source",
  );
  const initialHead = runGit("rev-parse", "HEAD");
  assert.match(initialHead, /^[a-f0-9]{40}$/);
  const runner = new JobRunner(path.join(state, "jobs"));
  t.after(async () => {
    await runner.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const scope = { device: "d1", project: "p1" };
  let liveTaskState = "waiting";
  let liveTaskObjective = "Implement exactly the reviewed goal";
  const dispatch = createDispatcher(
    {
      id: "d1",
      stateDir: state,
      projects: [{ id: "p1", root, writable: false, gates: {}, commands: {} }],
    },
    runner,
    () => ({
      features: ["read"],
      limits: { concurrent_jobs: 1 },
    }),
    {
      missionStatus(id, project) {
        assert.equal(project, "p1");
        return {
          id,
          project,
          tasks: [
            {
              taskId: binding.taskId,
              state: liveTaskState,
              objective: liveTaskObjective,
            },
          ],
        };
      },
    },
  );
  const catalogue = await dispatch("policy_catalog", scope, ["read"]);
  const policyDigest = createHash("sha256")
    .update(
      JSON.stringify({
        riskClasses: catalogue.riskClasses,
        approvalRequiredFor: catalogue.approvalRequiredFor,
        tools: catalogue.tools,
        commands: catalogue.commands,
      }),
    )
    .digest("hex");
  const bound = {
    ...binding,
    sourceSha: initialHead,
    policyDigest,
  };
  const verified = await dispatch(
    "mission_context_review",
    { ...scope, binding: bound },
    ["read"],
  );
  assert.equal(verified.status, "REFERENCES_MATCH_REVIEW_ONLY");
  assert.equal(verified.observedSourceSha, initialHead);
  assert.equal(verified.observedPolicyCatalogDigest, policyDigest);
  assert.equal(verified.contextMatched, true);
  assert.equal(verified.workAuthorized, false);
  assert.equal(verified.ownerApprovalVerified, false);
  assert.equal(verified.signedRuntimeVerified, false);
  const approvedGoal = createHash("sha256")
    .update(liveTaskObjective)
    .digest("hex");
  const preflight = (
    requestedTaskId,
    requestedAction,
    evidence = bound,
    expectedObjectiveSha256 = approvedGoal,
  ) =>
    dispatch(
      "mission_action_preflight",
      {
        ...scope,
        binding: evidence,
        requestedTaskId,
        expectedObjectiveSha256,
        requestedAction,
      },
      ["read"],
    );
  const waiting = await preflight(bound.taskId, "edit");
  assert.equal(waiting.referenceStatus, "REFERENCES_MATCH_REVIEW_ONLY");
  assert.equal(waiting.taskScopeMatched, true);
  assert.equal(waiting.objectiveMatched, true);
  assert.equal(waiting.contextMatched, true);
  assert.equal(waiting.status, "TASK_LEASE_REQUIRED");
  assert.equal(waiting.workAuthorized, false);
  assert.equal(waiting.leaseVerified, false);
  assert.equal(waiting.ownerApprovalVerified, false);
  assert.equal(waiting.actionExecuted, false);
  const foreign = await preflight(
    "33333333-3333-4333-8333-333333333333",
    "edit",
  );
  assert.equal(foreign.status, "ACTION_TASK_MISMATCH");
  assert.equal(foreign.taskScopeMatched, false);
  assert.equal(foreign.workAuthorized, false);
  const forgedGoal = await preflight(
    bound.taskId,
    "edit",
    bound,
    "f".repeat(64),
  );
  assert.equal(forgedGoal.status, "ACTION_OBJECTIVE_DRIFT");
  assert.equal(forgedGoal.contextMatched, false);
  assert.equal(forgedGoal.workAuthorized, false);
  liveTaskObjective = "A changed unapproved goal under the same task ID";
  const changedGoal = await preflight(bound.taskId, "edit");
  assert.equal(changedGoal.status, "ACTION_OBJECTIVE_DRIFT");
  assert.equal(changedGoal.objectiveMatched, false);
  assert.equal(changedGoal.actionExecuted, false);
  liveTaskObjective = "Implement exactly the reviewed goal";
  liveTaskState = "running";
  const editing = await preflight(bound.taskId, "edit");
  assert.equal(editing.status, "LEASE_AND_OWNER_GATES_REQUIRED");
  assert.equal(editing.contextMatched, true);
  assert.equal(editing.workAuthorized, false);
  const publishing = await preflight(bound.taskId, "publish");
  assert.equal(publishing.status, "PROTECTED_RELEASE_ADMISSION_REQUIRED");
  assert.equal(publishing.workAuthorized, false);
  await assert.rejects(
    dispatch(
      "mission_action_preflight",
      {
        ...scope,
        binding: bound,
        requestedTaskId: bound.taskId,
        expectedObjectiveSha256: approvedGoal,
        requestedAction: "edit",
      },
      ["write"],
    ),
    /ACCESS_DENIED/,
  );
  await assert.rejects(
    dispatch("mission_context_review", { ...scope, binding: bound }, ["write"]),
    /ACCESS_DENIED/,
  );
  const policyChanged = await dispatch(
    "mission_context_review",
    {
      ...scope,
      binding: { ...bound, policyDigest: "c".repeat(64) },
    },
    ["read"],
  );
  assert.equal(policyChanged.status, "POLICY_CATALOG_CHANGED");
  fs.appendFileSync(path.join(root, "README.md"), "uncommitted change\n");
  const dirty = await dispatch(
    "mission_context_review",
    { ...scope, binding: bound },
    ["read"],
  );
  assert.equal(dirty.status, "WORKTREE_NOT_CLEAN");
  assert.equal(dirty.workAuthorized, false);
  const dirtyPreflight = await preflight(bound.taskId, "edit");
  assert.equal(dirtyPreflight.status, "CONTEXT_REVIEW_REQUIRED");
  assert.equal(dirtyPreflight.referenceStatus, "WORKTREE_NOT_CLEAN");
  assert.equal(dirtyPreflight.workAuthorized, false);
  runGit("add", "--", "README.md");
  runGit(
    "-c",
    "user.name=KMJ CI",
    "-c",
    "user.email=ci@example.invalid",
    "commit",
    "-q",
    "-m",
    "new source revision",
  );
  const moved = await dispatch(
    "mission_context_review",
    { ...scope, binding: bound },
    ["read"],
  );
  assert.equal(moved.status, "SOURCE_DRIFT");
  assert.equal(moved.contextMatched, false);
  const movedPreflight = await preflight(bound.taskId, "test");
  assert.equal(movedPreflight.status, "CONTEXT_REVIEW_REQUIRED");
  assert.equal(movedPreflight.referenceStatus, "SOURCE_DRIFT");
  assert.equal(movedPreflight.actionExecuted, false);
});
