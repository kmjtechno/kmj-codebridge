import test from "node:test";
import assert from "node:assert/strict";
import {
  compileMissionSpec,
  missionSpecHandoff,
} from "../src/mission-spec.js";

const input = () => ({
  project: "codebridge",
  sourceSha: "a".repeat(40),
  policyDigest: "b".repeat(64),
  mode: "feature",
  goal: "Implement scoped change",
  constitution: ["No bypass"],
  criteria: ["Regression tests pass", "Scope verified"],
  tasks: [
    { key: "build", objective: "Build", dependsOn: [], criteria: [0] },
    {
      key: "qa",
      objective: "Verify",
      dependsOn: ["build"],
      criteria: [1],
    },
  ],
});

test("deterministic revision and task-scoped handoff", () => {
  const spec = compileMissionSpec(input());
  assert.equal(spec.revision, compileMissionSpec(input()).revision);
  const handoff = missionSpecHandoff(spec, "qa", spec.revision);
  assert.deepEqual(handoff.acceptance, ["Scope verified"]);
  assert.equal(handoff.workAuthorized, false);
  assert.throws(
    () => missionSpecHandoff({ ...spec, goal: "Changed" }, "qa", spec.revision),
    /DRIFT/,
  );
  assert.throws(
    () => missionSpecHandoff(spec, "unknown", spec.revision),
    /UNKNOWN/,
  );
});

test("reject missing coverage, cycles, duplicate tasks and invalid identity", () => {
  for (const mutate of [
    (x) => x.tasks.pop(),
    (x) => (x.tasks[0].dependsOn = ["qa"]),
    (x) => (x.tasks[1].key = "build"),
    (x) => (x.sourceSha = "invalid"),
    (x) => (x.tasks[0].criteria = [30]),
  ]) {
    const value = input();
    mutate(value);
    assert.throws(() => compileMissionSpec(value), /INVALID_MISSION_SPEC/);
  }
});

test("lightweight bug mode uses the same scope and revision checks", () => {
  const value = input();
  value.mode = "bug";
  const spec = compileMissionSpec(value);
  assert.notEqual(spec.revision, compileMissionSpec(input()).revision);
  assert.throws(
    () => missionSpecHandoff(spec, "build", "c".repeat(64)),
    /DRIFT/,
  );
});
